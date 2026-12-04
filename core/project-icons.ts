import { opendirSync, lstatSync, realpathSync } from "node:fs";
import { posix, join } from "node:path";
import { authorizeRepository, localOperatorId, sessionUser } from "./accounts.ts";
import { mode } from "./config.ts";
import { GitHub, githubConfig } from "./github/client.ts";
import { connection } from "./github/repositories.ts";
import { gitOutput } from "./index-providers.ts";
import { excludedProjectAsset, readProjectAsset } from "./local-source.ts";
import { iconLimit, normalizeProjectIcon } from "./project-icon-image.ts";
import { projectSelection } from "./service.ts";
import { withStore } from "./store.ts";
import type { GitFile } from "./git.ts";
import type { LocalSelection } from "./local-source.ts";
import type { Workspace } from "./model.ts";
import type { Store } from "./store.ts";

const metadata = ["index.html", "public/index.html", "src/index.html", "src/app.html", "app.html",
  "manifest.webmanifest", "manifest.json", "public/manifest.webmanifest", "public/manifest.json",
  "static/manifest.webmanifest", "static/manifest.json", "app/manifest.json", "app/manifest.webmanifest",
  "src-tauri/tauri.conf.json", "package.json", "electron-builder.json"];
const logos = ["favicon.ico", "favicon.svg", "favicon.png", "app/icon.svg", "app/icon.png", "app/favicon.ico",
  "app/apple-icon.png", "src/app/icon.svg", "src/app/icon.png", "src/app/favicon.ico",
  ...["public", "static", "src"].flatMap(dir => ["ico", "svg", "png", "webp", "jpg", "jpeg"].map(ext => dir + "/favicon." + ext)),
  "src-tauri/icons/icon.png", "src-tauri/icons/icon.ico", "build/icon.png", "build/icon.ico", "resources/icon.png",
  ...["public", "src/assets", "static", "assets"].flatMap(dir => ["svg", "png", "webp", "jpg", "jpeg", "ico"].map(ext => dir + "/logo." + ext))];
const extensions = /\.(ico|svg|png|webp|jpe?g)$/i;
const rootGroups = ["apps", "packages", "projects", "clients"];
const rootPattern = /^(?:apps|packages|projects|clients)\/[^/]+\//;
const publicFolders = ["public", "static", "src"];
const slots = 12;
const safePath = (path: string) => path.length <= 512 && !/[\u0000-\u001f\\:%?#]/.test(path)
  && path.split("/").every(part => part && part !== ".." && part !== "." && !part.startsWith("."))
  && !excludedProjectAsset(path) && !/(?:^|\/)(?:docs?|design|brand|vendor|node_modules|examples|third.party|tests?|fixtures)(?:\/|$)/i.test(path);
const records = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
const parseJson = (text: string) => { try { return records(JSON.parse(text)); } catch { return {}; } };
const attr = (tag: string, key: string) =>
  new RegExp(`(?:^|\\s)${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find(value => value !== undefined);

function referencedPaths(root: string, source: string, reference: string) {
  reference = reference.replace(/^%sveltekit\.assets%\//, "/");
  if (!reference || /[\\:%?#&]/.test(reference) || reference.startsWith("//")) return [];
  const relative = reference.replace(/^\//, "");
  const local = posix.normalize(reference.startsWith("/") ? relative : posix.join(posix.dirname(source), relative));
  const candidates = [local, ...publicFolders.map(dir => posix.join(dir, relative))];
  return candidates.map(path => root + path).filter(path => path.startsWith(root) && safePath(path));
}

export async function discoverProjectIcon(read: (path: string) => Promise<Buffer | undefined>, roots: string[] = []) {
  const explicit: string[] = [], implicit: string[] = [];
  const texts = new Map<string, Promise<Buffer | undefined>>();
  const get = (path: string) => {
    if (!texts.has(path)) texts.set(path, read(path));
    return texts.get(path)!;
  };
  for (const root of ["", ...roots.filter(safePath).slice(0, slots).map(path => path + "/")]) {
    const manifests = new Set<string>();
    const add = (source: string, reference: unknown, target = explicit) => {
      if (typeof reference === "string") target.push(...referencedPaths(root, source, reference).filter(path => extensions.test(path)));
    };
    for (const path of metadata) {
      const bytes = await get(root + path);
      if (!bytes || bytes.length > 48 * 1024) continue;
      const text = bytes.toString("utf8");
      if (path.endsWith(".html")) {
        for (const match of text.replace(/<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>/gi, "").matchAll(/<link\b[^>]{0,1024}>/gi)) {
          const rel = attr(match[0], "rel")?.toLowerCase().split(/\s+/) ?? [];
          const href = attr(match[0], "href") ?? "";
          if (rel.includes("icon") || rel.includes("apple-touch-icon")) add(path, href);
          if (rel.includes("manifest")) for (const candidate of referencedPaths(root, path, href)) {
            if (/\.(?:webmanifest|json)$/i.test(candidate)) manifests.add(candidate);
          }
        }
      } else if (/manifest\./.test(path)) manifests.add(root + path);
      else {
        const config = parseJson(text);
        const build = path === "package.json" ? records(config.build) : config;
        const resources = records(build.directories).buildResources;
        for (const platform of [build, records(build.win), records(build.mac), records(build.linux)]) {
          add(path, platform.icon);
          if (typeof resources === "string" && typeof platform.icon === "string") add(path, posix.join(resources, platform.icon));
        }
        const bundle = records(config.bundle).icon ?? records(records(config.tauri).bundle).icon;
        if (Array.isArray(bundle)) for (const icon of bundle.slice(0, 12)) add(path, icon);
      }
    }
    for (const path of [...manifests].slice(0, 8)) {
      const bytes = await get(path);
      if (!bytes || bytes.length > 48 * 1024) continue;
      const icons = parseJson(bytes.toString("utf8")).icons;
      if (Array.isArray(icons)) for (const icon of icons.slice(0, 16)) add(path.slice(root.length), records(icon).src);
    }
    implicit.push(...logos.map(path => root + path));
  }
  // Bound decoder work independently of the number of declared or conventional paths.
  let attempted = 0;
  for (const path of new Set([...explicit, ...implicit])) {
    const bytes = await get(path);
    if (!bytes) continue;
    if (++attempted > 16) break;
    try { return await normalizeProjectIcon(bytes); } catch { /* Try the next candidate. */ }
  }
  return null;
}

const appRoots = (paths: Iterable<string>) => [...new Set([...paths].filter(path => rootPattern.test(path))
  .map(path => path.split("/").slice(0, 2).join("/")))].sort().slice(0, slots);

function localRoots(selection: LocalSelection) {
  if (selection.files) return appRoots(selection.files);
  const roots: string[] = [];
  for (const folder of rootGroups) {
    const absolute = join(/* turbopackIgnore: true */ selection.root, folder);
    try {
      if (realpathSync.native(absolute) !== absolute) continue;
      const dir = opendirSync(absolute);
      try {
        for (let index = 0; index < 48; index++) {
          const entry = dir.readSync();
          if (!entry) break;
          if (entry.isDirectory() && !entry.isSymbolicLink()) roots.push(folder + "/" + entry.name);
        }
      } finally { dir.closeSync(); }
    } catch { /* Directory is absent or unavailable. */ }
  }
  return roots.sort();
}

function relevant(path: string) {
  if (!safePath(path)) return false;
  return extensions.test(path) || /(?:^|\/)[^/]+\.(?:html|json|webmanifest)$/i.test(path);
}

async function automatic(workspace: Workspace, selection?: LocalSelection, remote?: ReturnType<typeof connection>) {
  if (selection) {
    return discoverProjectIcon(async path => {
      try { return readProjectAsset(selection, path, iconLimit); } catch { return undefined; }
    }, localRoots(selection));
  }
  if (!workspace.commit || !/^[a-f0-9]{40,64}$/.test(workspace.commit)) return null;
  const commit = workspace.commit;
  const files = new Map<string, GitFile>();
  if (workspace.sourceMode === "committed" && workspace.repo) {
    if (!lstatSync(workspace.repo).isDirectory() || realpathSync.native(workspace.repo) !== workspace.repo) return null;
    const repo = workspace.repo;
    const raw = await gitOutput(repo, ["ls-tree", "-rlz", commit], 8 * 1024 * 1024).catch(() =>
      gitOutput(repo, ["ls-tree", "-rlz", commit, "--", ...metadata, ...logos], 128 * 1024));
    for (const entry of raw.toString("utf8").split("\0")) {
      const match = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t(.+)$/.exec(entry);
      if (match && Number(match[2]) <= iconLimit && relevant(match[3])) {
        files.set(match[3], { path: match[3], blob: match[1], size: Number(match[2]) });
      }
    }
    return discoverProjectIcon(async path => {
      const file = files.get(path);
      return file && gitOutput(repo, ["cat-file", "blob", file.blob], iconLimit);
    }, appRoots(files.keys()));
  }
  if (!remote || remote.state === "revoked") return null;
  const github = new GitHub(githubConfig());
  const token = await github.installationToken(remote.installation, remote.repository);
  const repository = await github.repository(token, remote.repository);
  let requests = 0;
  for await (const file of github.tree(token, repository, commit, () => {
    if (++requests > 32) throw new Error("Icon discovery reached its GitHub tree budget.");
  }, path => safePath(path) && path.split("/").length < 6)) {
    if (file && file.size <= iconLimit && relevant(file.path)) files.set(file.path, file);
  }
  let reads = 0;
  return discoverProjectIcon(async path => {
    const file = files.get(path);
    return file && ++reads <= 32 ? github.blobBytes(token, repository, file.blob, file.size) : undefined;
  }, appRoots(files.keys()));
}

const revisionOf = (item: Workspace) => item.snapshot ?? item.commit ?? "";
const pending = new Map<string, Promise<Buffer | null>>();

export async function projectIcon(token: string | undefined, id: string) {
  const load = (store: Store) => {
    const principal = sessionUser(store, token);
    if (!principal) return null;
    authorizeRepository(store, principal, id, "viewer");
    const item = store.workspace(id);
    const row = store.get("SELECT auto_image, auto_revision, checked_at, custom_image FROM project_appearance WHERE workspace_id=?", id);
    return { principal, item, row, namespace: store.cacheNamespace };
  };
  const info = withStore(load);
  if (!info) return null;
  const { item, row, namespace } = info;
  if (item.iconMode === "image") return row?.custom_image as unknown as Uint8Array | null;
  if (item.iconMode && item.iconMode !== "automatic") return null;
  const revision = revisionOf(item);
  const existing = row?.auto_revision === revision ? row.auto_image as unknown as Uint8Array | null : null;
  const ttl = item.sourceMode === "live" ? 60_000 : 24 * 60 * 60_000;
  const remote = item.sourceMode === "remote" ? withStore(store => connection(store, id)) : undefined;
  if (item.sourceMode === "remote" && (!remote || remote.state === "revoked")) return null;
  if (row?.auto_revision === revision && Date.now() - Number(row.checked_at) < ttl) return existing;
  if (item.sourceMode !== "remote" && (mode() !== "local" || info.principal.id !== localOperatorId)) return null;
  const key = namespace + ":" + id + ":" + revision;
  if (!pending.has(key) && pending.size < 3) {
    const task = (async () => {
      try {
        const source = withStore(store => ({
          selection: item.sourceMode === "live" ? projectSelection(store, id) : undefined,
          remote,
        }));
        const png = await automatic(item, source.selection, source.remote);
        withStore(store => {
          const current = load(store);
          if (!current || revisionOf(current.item) !== revision ||
              (remote && connection(store, id)?.installation !== remote.installation)) return;
          store.run("INSERT INTO project_appearance(workspace_id,auto_image,auto_revision,checked_at) VALUES (?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET auto_image=excluded.auto_image,auto_revision=excluded.auto_revision,checked_at=excluded.checked_at",
            id, png, revision, Date.now());
        });
        return png;
      } catch { return existing ? Buffer.from(existing) : null; }
    })().finally(() => pending.delete(key));
    pending.set(key, task);
  }
  const image = await pending.get(key);
  const current = withStore(load);
  if (!current || (remote && withStore(store => {
    const latest = connection(store, id);
    return !latest || latest.state === "revoked" || latest.installation !== remote.installation;
  }))) return null;
  if (current.item.iconMode === "image") return current.row?.custom_image as unknown as Uint8Array | null;
  return (!current.item.iconMode || current.item.iconMode === "automatic") && revisionOf(current.item) === revision
    ? (image ?? existing) : null;
}
