import { setting } from "./env.ts";
import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { tmpdir, totalmem } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { mode } from "./config.ts";

export interface GitFile {
  path: string;
  blob: string;
  size: number;
}

function positiveLimit(name: string, fallback: number, maximum: number) {
  const raw = setting(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > maximum) throw new Error(`SEMBREL_${name} must be an integer between 1 and ${maximum}.`);
  return value;
}

/**
 * Limits for providers that still hold a snapshot in memory (committed Git, ZIP and GitHub). Hosted installations keep
 * the conservative defaults; a local installation scales them with system memory. Live folders use the staged engine
 * and its per-project budgets instead.
 */
export function indexLimits() {
  const memory = totalmem() / 1024 ** 3, local = mode() === "local";
  const [files, mib] = !local ? [2500, 16] : memory >= 16 ? [20_000, 128] : memory >= 8 ? [10_000, 64] : [2500, 16];
  return { files: positiveLimit("INDEX_MAX_FILES", files, 100000), mib: positiveLimit("INDEX_MAX_MIB", mib, 256) };
}
const secret = /(?:^|[/_.-])(?:\.?env|secrets?|credentials?|passwords?|private[-_.]?keys?|id_rsa|id_ed25519)(?:$|[/_.-])/i;
const excluded = /(?:^|\/)(?:node_modules|vendor|dist|build|coverage|generated|__generated__|fixtures|\.next|\.sema|\.sembrel|\.git|\.turbo)(?:\/|$)/i;
// TypeScript and JavaScript project configs are read only for import path aliases (compilerOptions.paths),
// and declarative MCP server manifests are read for configured external definitions.
const supported = /(?:\.(?:[cm]?[jt]sx?|md|prisma|sql)|(?:^|\/)(?:package|\.?mcp)\.json|(?:^|\/)(?:tsconfig(?:\.[\w-]+)?|jsconfig)\.json)$/i;
export const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export const excludedPath = (path: string) => secret.test(path) || excluded.test(path);
export const maxSourceBytes = 256 * 1024;

export function eligibleFile(file: GitFile, additionalText = false) {
  return file.size >= 0 && file.size <= maxSourceBytes && !file.path.includes("\uFFFD") &&
    (supported.test(file.path) || additionalText) && !excludedPath(file.path) &&
    !/(?:\.min\.|\.generated\.|\.d\.ts$|package-lock\.json$)/i.test(file.path);
}

export function validateFileBudget(files: GitFile[]) {
  const limits = indexLimits();
  const bytes = files.reduce((total, file) => total + file.size, 0);
  if (files.length > limits.files || bytes > limits.mib * 1024 * 1024) {
    throw new Error(`Repository exceeds the analyzer’s limit: ${files.length} eligible files, ${(bytes / 1048576).toFixed(2)} MiB. Limits: ${limits.files} files or ${limits.mib} MiB. Open a local checkout as live files to use adjustable per-project budgets, or narrow the import.`);
  }
}

export function decodeSource(data: Uint8Array) {
  if (data.includes(0)) return undefined;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if (!/(?:@generated|do not edit.*generated|generated.*do not edit)/i.test(text.slice(0, 512)) &&
      !/-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-ant-)[A-Za-z0-9_]{20,}/.test(text)) return text;
  } catch {
    // Non-UTF-8 content is outside the supported analysis scope.
  }
}

let gitPath: string | undefined;

/**
 * Absolute path of the git executable. Spawning a bare "git" with the repository as cwd would let Windows run a
 * git.exe committed to that repository, so lookup uses absolute PATH entries only and git runs from a neutral cwd.
 */
export function gitExecutable() {
  if (gitPath) return gitPath;
  const configured = setting("GIT");
  if (configured) {
    if (!isAbsolute(configured)) throw new Error("SEMBREL_GIT must be an absolute path to the git executable.");
    return gitPath = configured;
  }
  const name = process.platform === "win32" ? "git.exe" : "git";
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory || !isAbsolute(directory)) continue;
    try {
      const candidate = join(directory, name);
      if (statSync(candidate).isFile()) return gitPath = candidate;
    } catch {
      // Not in this PATH entry.
    }
  }
  throw new Error("Git was not found on PATH. Install Git or set SEMBREL_GIT to its absolute path.");
}

function git(directory: string, args: string[], input?: string, maxBuffer = 32 * 1024 * 1024): Buffer {
  const result = spawnSync(/* turbopackIgnore: true */ gitExecutable(), ["-C", directory, "--no-replace-objects", "-c", "core.fsmonitor=false", ...args], {
    cwd: tmpdir(), windowsHide: true, input, maxBuffer,
    timeout: 15_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
  });
  if (result.error) throw new Error(`Git could not complete: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`Git could not ${args[0] === "rev-parse" ? "find a committed repository at that path" : "read the committed snapshot"}.`);
  return result.stdout;
}

/** A local repository's canonical root and the commit a ref names. Refs are data and cannot be options or ranges. */
export function resolveRevision(directory: string, ref = "HEAD") {
  if (!isAbsolute(directory)) throw new Error("Enter an absolute path to the local Git repository.");
  if (!/^[\w./@^~{}-]{1,200}$/.test(ref) || ref.startsWith("-") || ref.includes("..")) throw new Error("Enter a branch, tag or commit.");
  let requested: string;
  try {
    requested = realpathSync(directory);
    if (!statSync(requested).isDirectory()) throw new Error();
  } catch {
    throw new Error("That repository directory could not be opened.");
  }
  const repo = realpathSync(git(requested, ["rev-parse", "--show-toplevel"]).toString("utf8").trimEnd());
  const commit = git(repo, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).toString("utf8").trim();
  if (!oid.test(commit)) throw new Error("Git returned an invalid commit ID.");
  return { repo, commit };
}

export function snapshot(directory: string) {
  if (!isAbsolute(directory)) throw new Error("Enter an absolute path to the local Git repository.");
  let requested: string;
  try {
    requested = realpathSync(directory);
    if (!statSync(requested).isDirectory()) throw new Error();
  } catch {
    throw new Error("That repository directory could not be opened.");
  }
  const root = git(requested, ["rev-parse", "--show-toplevel"]).toString("utf8").trimEnd();
  const repo = realpathSync(root);
  const commit = git(repo, ["rev-parse", "--verify", "HEAD^{commit}"]).toString("utf8").trim();
  if (!oid.test(commit)) throw new Error("Git returned an invalid commit ID.");
  const entries = git(repo, ["ls-tree", "-r", "-l", "-z", commit]).toString("utf8").split("\0");
  const files: GitFile[] = [];
  for (const entry of entries) {
    const match = /^(100644|100755) blob ([a-f0-9]+) +(\d+)\t([\s\S]+)$/.exec(entry);
    if (!match) continue;
    const [, , blob, length, path] = match;
    const size = Number(length);
    const file = { path, blob, size };
    if (eligibleFile(file)) files.push(file);
  }
  validateFileBudget(files);
  return { repo, commit, files };
}

export function readBlobs(repo: string, files: GitFile[]) {
  if (!files.length) return new Map<string, string>();
  const unique = [...new Map(files.map(file => [file.blob, file])).values()];
  const responseBytes = unique.reduce((total, file) => total + file.size + 100, 0);
  const bytes = git(repo, ["cat-file", "--batch"], unique.map(file => `${file.blob}\n`).join(""), responseBytes);
  const contents = new Map<string, string>();
  let cursor = 0;
  for (const file of unique) {
    const headerEnd = bytes.indexOf(10, cursor);
    const dataStart = headerEnd + 1;
    const dataEnd = dataStart + file.size;
    if (headerEnd < 0 || bytes.toString("ascii", cursor, headerEnd) !== `${file.blob} blob ${file.size}` ||
      bytes[dataEnd] !== 10) throw new Error("Git returned an incomplete or invalid blob.");
    const text = decodeSource(bytes.subarray(dataStart, dataEnd));
    if (text !== undefined) contents.set(file.blob, text);
    cursor = dataEnd + 1;
  }
  return contents;
}

export function blobSize(repo: string, blob: string) {
  if (!oid.test(blob)) throw new Error("Invalid evidence object ID.");
  const size = Number(git(repo, ["cat-file", "-s", blob]).toString("ascii").trim());
  if (!Number.isInteger(size) || size < 0 || size > maxSourceBytes) throw new Error("Evidence exceeds the supported file size.");
  return size;
}
