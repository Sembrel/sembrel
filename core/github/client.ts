import { setting } from "../env.ts";
import { createHash, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { decodeSource, maxSourceBytes, oid } from "../git.ts";
import { mode, publicOrigin } from "../config.ts";
import type { GitFile } from "../git.ts";

export const githubId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const branchName = z.string().trim().min(1).max(240)
  .refine(name => !/[\x00-\x20\x7f~^:?*[\]\\]|[.@]$|\.\.|@\{|\/\//.test(name) &&
    name.split("/").every(part => part && !part.startsWith(".") && !part.endsWith(".lock")), "Enter a valid Git branch name.");
const hash = z.string().regex(/^[a-f0-9]{40}$/);
const fullName = z.string().max(180).regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/).refine(value => !/\/\.{1,2}$/.test(value));
const repositorySchema = z.object({ id: githubId, full_name: fullName, default_branch: branchName, private: z.boolean() });
const installationSchema = z.object({
  id: githubId, account: z.object({ login: z.string().max(100), type: z.string().max(30) }).nullable(), suspended_at: z.string().nullable().optional(),
});
const authorizationSchema = z.object({ access_token: z.string().min(1).max(512), expires_in: z.number().positive().optional() });
const userSchema = z.object({ id: githubId, login: z.string().regex(/^[A-Za-z0-9-]{1,100}$/),
  name: z.string().max(200).nullable().optional() });
const treeSchema = z.object({ truncated: z.boolean(), tree: z.array(z.object({ path: z.string().min(1).max(4096),
  mode: z.string(), type: z.string(), size: z.number().int().nonnegative().optional(), sha: hash })) });
export type Repository = z.infer<typeof repositorySchema>;
export type Installation = z.infer<typeof installationSchema>;

export interface GitHubConfig {
  slug: string;
  clientId: string;
  clientSecret: string;
  privateKey: string;
  callback: string;
}

export function githubAvailable() {
  return Boolean(setting("GITHUB_APP_SLUG") && setting("GITHUB_CLIENT_ID") &&
    setting("GITHUB_CLIENT_SECRET") && setting("GITHUB_PRIVATE_KEY_FILE") && setting("GITHUB_CALLBACK_URL"));
}

export function githubConfig(): GitHubConfig {
  if (!githubAvailable()) throw new Error("Configure the GitHub App on this Sembrel installation first.");
  const slug = z.string().regex(/^[a-z0-9-]{1,100}$/).parse(setting("GITHUB_APP_SLUG"));
  const callback = new URL(setting("GITHUB_CALLBACK_URL")!);
  const origin = mode() === "hosted" ? publicOrigin() : null;
  const allowedHost = origin ? callback.origin === origin
    : callback.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(callback.hostname);
  if (!allowedHost || callback.pathname !== "/api/github/callback" || callback.search || callback.hash || callback.username || callback.password) {
    throw new Error(origin ? "SEMBREL_GITHUB_CALLBACK_URL must be SEMBREL_PUBLIC_URL followed by /api/github/callback."
      : "SEMBREL_GITHUB_CALLBACK_URL must be a loopback URL ending in /api/github/callback.");
  }
  let privateKey: string;
  try {
    privateKey = readFileSync(/* turbopackIgnore: true */ setting("GITHUB_PRIVATE_KEY_FILE")!, "utf8");
  } catch {
    throw new Error("The configured GitHub App private key file could not be read.");
  }
  return { slug, clientId: setting("GITHUB_CLIENT_ID")!, clientSecret: setting("GITHUB_CLIENT_SECRET")!,
    privateKey, callback: callback.href };
}

export class GitHubError extends Error {
  status: number;
  retryAfter: number;
  constructor(status: number, retryAfter: number) {
    const message = retryAfter ? "GitHub’s rate limit was reached." : ({
      401: "GitHub authorization has expired. Authorize again.",
      403: "GitHub denied access. Check App permissions, organization approval, and repository access.",
      404: "GitHub could not find the installation, repository, or branch.",
      409: "GitHub could not read a committed snapshot. Check that the branch has at least one commit.",
    } as Record<number, string>)[status] ?? `GitHub returned HTTP ${status}. Try again or check GitHub’s status.`;
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export async function limitedBody(response: Pick<Response, "body">, limit: number) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return Buffer.concat(chunks, total);
      total += part.value.length;
      if (total > limit) {
        await reader.cancel();
        throw new Error("The request or response exceeded the supported size.");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
}

export class GitHub {
  readonly config: GitHubConfig;
  private fetch: typeof fetch;

  constructor(config: GitHubConfig, transport: typeof fetch = fetch) {
    this.config = config;
    this.fetch = transport;
  }

  private async request<T>(url: string, schema: z.ZodType<T>, options: { token?: string; body?: object; limit?: number } = {}) {
    const response = await this.fetch(url, {
      method: options.body ? "POST" : "GET", redirect: "error", cache: "no-store",
      headers: { Accept: url.startsWith("https://api.github.com/") ? "application/vnd.github+json" : "application/json",
        "User-Agent": "Sembrel/0.2", "X-GitHub-Api-Version": "2022-11-28",
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.body ? { "Content-Type": "application/json" } : {}) },
      body: options.body ? JSON.stringify(options.body) : undefined, signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const reset = response.headers.get("x-ratelimit-reset");
      const seconds = Number(response.headers.get("retry-after")) ||
        (reset && response.headers.get("x-ratelimit-remaining") === "0" ? Number(reset) - Math.floor(Date.now() / 1000) : 0);
      throw new GitHubError(response.status, Math.max(0, seconds || (response.status === 429 ? 60 : 0)));
    }
    const bytes = await limitedBody(response, options.limit || 2 * 1024 * 1024);
    const parsed = schema.safeParse(JSON.parse(bytes.toString("utf8")));
    if (!parsed.success) throw new Error("GitHub returned an unexpected response. Check authorization and App configuration.");
    return parsed.data;
  }

  private api<T>(path: string, schema: z.ZodType<T>, token: string, options?: { body?: object; limit?: number }) {
    return this.request(`https://api.github.com${path}`, schema, { ...options, token });
  }

  authorizationUrl(state: string, verifier: string) {
    const url = new URL("https://github.com/login/oauth/authorize");
    url.search = new URLSearchParams({ client_id: this.config.clientId, redirect_uri: this.config.callback,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state }).toString();
    return url;
  }

  authorize(code: string, verifier: string) {
    return this.request("https://github.com/login/oauth/access_token", authorizationSchema, { body: {
      client_id: this.config.clientId, client_secret: this.config.clientSecret, code,
      redirect_uri: this.config.callback, code_verifier: verifier,
    } });
  }

  user(token: string) { return this.api("/user", userSchema, token); }

  installations(token: string, page: number) {
    return this.api(`/user/installations?per_page=50&page=${page}`,
      z.object({ total_count: z.number().int().nonnegative(), installations: z.array(installationSchema) }), token);
  }

  repositories(token: string, installation: number, page: number) {
    return this.api(`/user/installations/${githubId.parse(installation)}/repositories?per_page=50&page=${page}`,
      z.object({ total_count: z.number().int().nonnegative(), repositories: z.array(repositorySchema) }), token);
  }

  async select(token: string, installation: number, repository: number) {
    for (let page = 1; page <= 20; page++) {
      const result = await this.repositories(token, installation, page);
      const match = result.repositories.find(item => item.id === repository);
      if (match) return match;
      if (!result.repositories.length || page * 50 >= result.total_count) break;
    }
    throw new Error("That repository was not found among the first 1,000 repositories available to this GitHub account and installation.");
  }

  async installationToken(installation: number, repository: number) {
    const now = Math.floor(Date.now() / 1000);
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const body = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: this.config.clientId, iat: now - 60, exp: now + 480 })}`;
    const jwt = `${body}.${sign("RSA-SHA256", Buffer.from(body), this.config.privateKey).toString("base64url")}`;
    const { token } = await this.api(`/app/installations/${githubId.parse(installation)}/access_tokens`,
      z.object({ token: z.string().min(1).max(512) }), jwt, { body: {
        repository_ids: [githubId.parse(repository)], permissions: { contents: "read" },
      } });
    return token;
  }

  async repository(token: string, repository: number) {
    const result = await this.api("/installation/repositories?per_page=50",
      z.object({ repositories: z.array(repositorySchema) }), token);
    const match = result.repositories.find(item => item.id === repository);
    if (!match) throw new Error("The installation token no longer has access to this repository.");
    return match;
  }

  async branchTip(token: string, repository: Repository, branch: string) {
    const base = `/repos/${fullName.parse(repository.full_name)}`;
    const branchInfo = await this.api(`${base}/branches/${encodeURIComponent(branchName.parse(branch))}`,
      z.object({ commit: z.object({ sha: hash }) }), token);
    return branchInfo.commit.sha;
  }

  async *tree(token: string, repository: Repository, commit: string, heartbeat: () => void,
    includeDirectory: (path: string) => boolean): AsyncGenerator<GitFile | null> {
    const base = `/repos/${fullName.parse(repository.full_name)}/git`;
    heartbeat();
    const ref = await this.api(`${base}/commits/${hash.parse(commit)}`, z.object({ tree: z.object({ sha: hash }) }), token);
    const tree = (sha: string, recursive = false) => {
      heartbeat();
      return this.api(`${base}/trees/${sha}${recursive ? "?recursive=1" : ""}`, treeSchema, token, { limit: 12 * 1024 * 1024 });
    };
    const file = (entry: z.infer<typeof treeSchema>["tree"][number], path: string) =>
      entry.type === "blob" && ["100644", "100755"].includes(entry.mode) && entry.size !== undefined
        ? { path, blob: entry.sha, size: entry.size } : null;
    const recursive = await tree(ref.tree.sha, true);
    if (!recursive.truncated) {
      for (const entry of recursive.tree) yield file(entry, entry.path);
      return;
    }

    // A recursive response can be incomplete. Walk individual subtrees from the same immutable root.
    const pending = [{ sha: ref.tree.sha, prefix: "" }];
    let entries = 0;
    while (pending.length) {
      const { sha, prefix } = pending.pop()!;
      const result = await tree(sha);
      if (result.truncated) throw new Error("GitHub truncated a single directory. Scope the repository to smaller directories or index a local checkout.");
      for (const entry of result.tree) {
        const path = `${prefix}${entry.path}`;
        if (++entries > 500_000) throw new Error("The GitHub tree exceeds the 500,000-entry traversal limit. Narrow the indexing scope.");
        if (path.length > 4096 || entry.path.includes("/")) throw new Error("GitHub returned an invalid tree path.");
        if (entry.type === "tree" && entry.mode === "040000" && includeDirectory(path)) pending.push({ sha: entry.sha, prefix: `${path}/` });
        yield file(entry, path);
      }
    }
  }

  async blobBytes(token: string, repository: Repository, blob: string, size?: number) {
    if (!oid.test(blob)) throw new Error("Invalid evidence object ID.");
    const result = await this.api(`/repos/${fullName.parse(repository.full_name)}/git/blobs/${blob}`,
      z.object({ sha: hash, size: z.number().int().nonnegative().max(maxSourceBytes), encoding: z.literal("base64"), content: z.string() }),
      token, { limit: 512 * 1024 });
    const bytes = Buffer.from(result.content, "base64");
    const digest = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    if (blob !== result.sha || blob !== digest || bytes.length !== result.size || (size !== undefined && size !== result.size)) {
      throw new Error("GitHub returned evidence that did not match the indexed Git object.");
    }
    return bytes;
  }

  async blob(token: string, repository: Repository, blob: string) {
    return decodeSource(await this.blobBytes(token, repository, blob));
  }
}
