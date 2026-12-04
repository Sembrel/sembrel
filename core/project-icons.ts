import { createHash } from "node:crypto";
import { opendirSync, lstatSync, realpathSync } from "node:fs";
import { posix, join } from "node:path";
import { authorizeRepository, localOperatorId, sessionUser } from "./accounts.ts";
import { mode } from "./config.ts";
import { GitHub, githubConfig } from "./github/client.ts";
import { connection } from "./github/repositories.ts";
import { gitOutput } from "./index-providers.ts";
import { excludedProjectAsset, readProjectAsset } from "./local-source.ts";
import { iconLimit, inspectProjectIcon } from "./project-icon-image.ts";
import { projectSelection } from "./service.ts";
import { withStore } from "./store.ts";
import type { GitFile } from "./git.ts";
import type { LocalSelection } from "./local-source.ts";
import type { Workspace } from "./model.ts";
import type { DiscoveredIcon } from "./project-identity.ts";
import type { Store } from "./store.ts";

const metadata = ["index.html", "public/index.html", "src/index.html", "src/app.html", "app.html",
  "manifest.webmanifest", "manifest.json", "public/manifest.webmanifest", "public/manifest.json",
  "static/manifest.webmanifest", "static/manifest.json", "app/manifest.json", "app/manifest.webmanifest",
  "src-tauri/tauri.conf.json", "package.json", "product.json", "electron-builder.json", "electron-builder.yml", "electron-builder.yaml",
  "pubspec.yaml", "flutter_launcher_icons.yaml", "Package.appxmanifest", "Info.plist", "macos/Runner/Info.plist", "app/src/main/AndroidManifest.xml", "android/app/src/main/AndroidManifest.xml"];
const logos = ["favicon.ico", "favicon.svg", "favicon.png", "app/icon.svg", "app/icon.png", "app/favicon.ico",
  "app/apple-icon.png", "src/app/icon.svg", "src/app/icon.png", "src/app/favicon.ico",
  ...["public", "static", "src"].flatMap(dir => ["ico", "svg", "png", "webp", "jpg", "jpeg"].map(ext => dir + "/favicon." + ext)),
  "src-tauri/icons/icon.png", "src-tauri/icons/icon.ico", "build/icon.png", "build/icon.ico", "resources/icon.png",
  ...["public", "src/assets", "static", "assets"].flatMap(dir => ["svg", "png", "webp", "jpg", "jpeg", "ico"].map(ext => dir + "/logo." + ext))];
const extensions = /\.(ico|icns|svg|png|webp|jpe?g)$/i;
const rootGroups = ["apps", "packages", "projects", "clients"];
const rootPattern = /^(?:apps|packages|projects|clients)\/[^/]+\//;
const publicFolders = ["public", "static", "src"];
const slots = 12;
const safePath = (path: string) => path.length <= 512 && !/[\u0000-\u001f\\:%?#]/.test(path)
  && path.split("/").every(part => part && part !== ".." && part !== "." && !part.startsWith("."))
  && !excludedProjectAsset(path) && !/(?:^|\/)(?:docs?|design|vendor|node_modules|examples|third.party|tests?|fixtures)(?:\/|$)/i.test(path);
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

const candidateDirectory = /(?:^|\/)(?:resources|assets|icons?|brand(?:ing)?|build|public|static|mipmap[^/]*|drawable[^/]*|[^/]+\.app|\.xcassets|[^/]+\.xcassets|[^/]+\.appiconset)(?:\/|$)/i;
const platformStem = /^((?:.*\/)?)resources\/(win32|linux|darwin)\/([^/.]+)\.(?:ico|icns|png)$/i;
const iconWords = /favicon|app[_. -]?icon|logo|(?:^|[_. -])icon|launcher/i;
const metadataFile = /(?:\.desktop|\.rc|\/Info\.plist)$/i;
const unrelated = /(?:^|[\/_. -])(?:screenshots?|banner|illustrations?|badge|splash|framework|default|filetype)(?:[\/_. -]|$)/i;
const brandKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

export async function discoverProjectIcons(read: (path: string) => Promise<Buffer | undefined>, roots: string[] = [],
  inventory: string[] = [], projectName = "") {
  const ranked = new Map<string, { score: number; reason: string }>();
  const addRank = (path: string, score: number, reason: string) => {
    if (safePath(path) && extensions.test(path) && (!ranked.has(path) || ranked.get(path)!.score < score)) ranked.set(path, { score, reason });
  };
  const names = new Set([brandKey(projectName)]);
  const files = inventory.filter(safePath);
  const stems = new Map<string, Set<string>>();
  for (const path of files) {
    const match = platformStem.exec(path);
    if (!match) continue;
    const key = match[1] + match[3];
    const platforms = stems.get(key) ?? new Set<string>();
    platforms.add(match[2].toLowerCase());
    stems.set(key, platforms);
  }
  const texts = new Map<string, Promise<Buffer | undefined>>();
  const get = (path: string) => {
    if (!texts.has(path)) texts.set(path, read(path));
    return texts.get(path)!;
  };
  for (const root of ["", ...roots.filter(safePath).slice(0, slots).map(path => path + "/")]) {
    const manifests = new Set<string>();
    const add = (source: string, reference: unknown) => {
      if (typeof reference !== "string") return;
      const variants = extensions.test(reference) ? [reference] : [reference, ...["png", "ico", "icns", "svg"].map(ext => reference + "." + ext)];
      for (const variant of variants) {
        for (const path of referencedPaths(root, source, variant)) addRank(path, root ? 175 : 190, "Declared in " + root + source);
      }
      const stem = posix.basename(reference, posix.extname(reference));
      if (!reference.includes("/") || reference.startsWith("@mipmap/") || reference.startsWith("@drawable/")) {
        for (const path of files) if (path.startsWith(root) && extensions.test(path) && candidateDirectory.test(path) &&
          posix.basename(path, posix.extname(path)) === stem) addRank(path, root ? 155 : 170, "Named in " + root + source);
      }
    };
    const extra = files.filter(path => path.startsWith(root) && metadataFile.test(path) &&
      (root || !rootPattern.test(path))).slice(0, 12).map(path => path.slice(root.length));
    for (const path of new Set([...metadata, ...extra])) {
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
      else if (path.endsWith(".desktop")) {
        add(path, /^Icon\s*=\s*([^\r\n]+)$/mi.exec(text)?.[1]?.trim());
      } else if (path.toLowerCase().endsWith(".appxmanifest")) {
        for (const match of text.matchAll(/\b(?:Logo|Square(?:44|150)x(?:44|150)Logo)="([^"]+)"/gi)) add(path, match[1].replaceAll("\\", "/"));
      } else if (path.endsWith(".rc")) {
        const icon = /^\s*(?:IDI_(?:(?:APP|APPLICATION|MAIN)(?:_?ICON)?|ICON1)|(?:APP|APPLICATION|MAIN)_?ICON|1)\s+ICON\s+"([^"]+)"/mi.exec(text);
        add(path, icon?.[1]?.replaceAll("\\", "/"));
      } else if (path.endsWith("Info.plist")) {
        add(path, /<key>\s*CFBundleIcon(?:File|Name)\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/.exec(text)?.[1]);
      } else if (path.endsWith("AndroidManifest.xml")) {
        add(path, /\bandroid:icon\s*=\s*"(@(?:mipmap|drawable)\/[\w]+)"/.exec(text)?.[1]);
      } else if (/\.ya?ml$/i.test(path)) {
        for (const key of ["icon", "image_path", "image_path_android", "image_path_ios"]) {
          const value = new RegExp("^\\s*" + key + "\\s*:\\s*[\"\x27]?([\\w./ -]+)[\"\x27]?\\s*$", "mi").exec(text)?.[1]?.trim();
          add(path, value);
        }
      } else {
        const config = parseJson(text);
        for (const key of ["productName", "name", "applicationName", "nameShort", "nameLong", "linuxIconName"]) {
          if (typeof config[key] === "string") names.add(brandKey(config[key]));
        }
        add(path, config.icon);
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
    for (const path of logos) addRank(root + path, (root ? 65 : 75) - (/(?:^|\/)logo\./.test(path) ? 25 : 0), "Application icon convention");
  }
  for (const path of files) {
    if (!extensions.test(path) || unrelated.test(path)) continue;
    const name = posix.basename(path, posix.extname(path));
    const key = brandKey(name);
    const match = platformStem.exec(path);
    const platforms = match && stems.get(match[1] + match[3]);
    if (platforms && platforms.has("linux") && platforms.size >= 2) {
      addRank(path, 132 + (path.endsWith(".png") ? 8 : 0), "Matching application icon across desktop platforms");
    }
    const named = key.length >= 3 && names.has(key);
    if (candidateDirectory.test(path) && (iconWords.test(name) || named)) {
      addRank(path, named ? 105 : 45, named ? "Matches the product name" : "Icon filename in application assets");
    }
  }
  const scored: (DiscoveredIcon & { score: number })[] = [];
  const images = new Set<string>();
  let attempted = 0;
  for (const [path, item] of [...ranked].sort(([a, x], [b, y]) => y.score - x.score || a.localeCompare(b))) {
    const bytes = await get(path);
    if (!bytes) continue;
    if (++attempted > 24) break;
    try {
      const { png, width, height, hasAlpha } = await inspectProjectIcon(bytes);
      const png64 = png.toString("base64");
      if (images.has(png64)) continue;
      images.add(png64);
      const quality = (Math.min(width, height) >= 24 ? 6 : -12) + (hasAlpha ? 3 : 0) -
        (Math.max(width, height) / Math.min(width, height) > 1.5 ? 30 : 0);
      scored.push({ id: createHash("sha256").update(path).update("\0").update(png).digest("hex"), path, reason: item.reason, png: png64, score: item.score + quality });
    } catch { /* Unsupported or unsafe candidates leave the others available. */ }
  }
  return scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, 12)
    .map(({ id, path, reason, png }) => ({ id, path, reason, png }));
}

export async function discoverProjectIcon(read: (path: string) => Promise<Buffer | undefined>, roots: string[] = []) {
  const [first] = await discoverProjectIcons(read, roots);
  return first ? Buffer.from(first.png, "base64") : null;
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
  return roots.filter(safePath).sort();
}

const scanFolders = ["resources", "assets", "icons", "branding", "brand", "build", "public", "static", "app",
  "src/assets", "src/main", "res", "src-tauri", "android/app/src/main", "macos/Runner", "linux", "windows"];

function localInventory(selection: LocalSelection, roots: string[]) {
  if (selection.files) return selection.files;
  const files: string[] = [];
  const dirs = ["", ...["", ...roots.slice(0, slots)].flatMap(root => scanFolders.map(dir => root ? root + "/" + dir : dir))];
  let visited = 0;
  for (let index = 0; index < dirs.length && index < 320 && visited < 4000; index++) {
    const path = dirs[index];
    if (path && !safePath(path)) continue;
    const absolute = join(/* turbopackIgnore: true */ selection.root, path);
    try {
      if (realpathSync.native(absolute) !== absolute) continue;
      const directory = opendirSync(absolute);
      try {
        for (let count = 0; count < 160 && visited < 4000; count++, visited++) {
          const entry = directory.readSync();
          if (!entry) break;
          const child = path ? path + "/" + entry.name : entry.name;
          if (entry.isSymbolicLink() || !safePath(child)) continue;
          if (entry.isFile() && relevant(child)) files.push(child);
          if (entry.isDirectory() && (path || child.endsWith(".app")) && child.split("/").length <= 9) dirs.push(child);
        }
      } finally { directory.closeSync(); }
    } catch { /* An optional asset directory is unavailable. */ }
  }
  return files;
}

function relevant(path: string) {
  if (!safePath(path)) return false;
  return extensions.test(path) || metadataFile.test(path) || /(?:^|\/)[^/]+\.(?:html|json|webmanifest|ya?ml|xml)$/i.test(path);
}

async function automatic(workspace: Workspace, selection?: LocalSelection, remote?: ReturnType<typeof connection>) {
  if (selection) {
    const roots = localRoots(selection);
    return discoverProjectIcons(async path => {
      try { return readProjectAsset(selection, path, iconLimit); } catch { return undefined; }
    }, roots, localInventory(selection, roots), workspace.name);
  }
  if (!workspace.commit || !/^[a-f0-9]{40,64}$/.test(workspace.commit)) return null;
  const commit = workspace.commit;
  const files = new Map<string, GitFile>();
  if (workspace.sourceMode === "committed" && workspace.repo) {
    if (!lstatSync(workspace.repo).isDirectory() || realpathSync.native(workspace.repo) !== workspace.repo) return null;
    const repo = workspace.repo;
    const raw = await gitOutput(repo, ["ls-tree", "-rlz", commit], 8 * 1024 * 1024).catch(() =>
      gitOutput(repo, ["ls-tree", "-rlz", commit, "--", ...metadata, ...logos, "resources", "icons", "branding", "src-tauri/icons"], 512 * 1024));
    for (const entry of raw.toString("utf8").split("\0")) {
      const match = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t(.+)$/.exec(entry);
      if (match && Number(match[2]) <= iconLimit && relevant(match[3])) {
        files.set(match[3], { path: match[3], blob: match[1], size: Number(match[2]) });
      }
    }
    return discoverProjectIcons(async path => {
      const file = files.get(path);
      return file && gitOutput(repo, ["cat-file", "blob", file.blob], iconLimit);
    }, appRoots(files.keys()), [...files.keys()], workspace.name);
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
  let imageReads = 0, metadataReads = 0;
  return discoverProjectIcons(async path => {
    const file = files.get(path);
    return file && (extensions.test(path) ? ++imageReads <= 24 : ++metadataReads <= 24) ? github.blobBytes(token, repository, file.blob, file.size) : undefined;
  }, appRoots(files.keys()), [...files.keys()], workspace.name);
}

const revisionOf = (item: Workspace) => item.snapshot ?? item.commit ?? "";
const pending = new Map<string, Promise<DiscoveredIcon[]>>();

export function cachedProjectIcons(store: Store, id: string) {
  const row = store.get("SELECT candidates, auto_revision FROM project_appearance WHERE workspace_id=?", id);
  return row?.candidates && row.auto_revision === revisionOf(store.workspace(id)) ? JSON.parse(String(row.candidates)) as DiscoveredIcon[] : [];
}

function iconState(token: string | undefined, id: string, rescan = false) {
  return withStore(store => {
    const principal = sessionUser(store, token);
    if (!principal) return null;
    authorizeRepository(store, principal, id, rescan ? "admin" : "viewer");
    const item = store.workspace(id);
    const row = store.get("SELECT candidates, auto_revision, checked_at, custom_image, selected_source, selected_reason FROM project_appearance WHERE workspace_id=?", id);
    const remote = item.sourceMode === "remote" ? connection(store, id) : undefined;
    return { principal, item, row, remote, namespace: store.cacheNamespace };
  });
}

async function refresh(token: string | undefined, id: string, rescan = false): Promise<DiscoveredIcon[]> {
  const info = iconState(token, id, rescan);
  if (!info) return [];
  const { item, row, remote, namespace } = info;
  if (item.sourceMode === "remote" && (!remote || remote.state === "revoked")) return [];
  if (item.sourceMode !== "remote" && (mode() !== "local" || info.principal.id !== localOperatorId)) return [];
  const revision = revisionOf(item);
  const cached = row?.candidates && row.auto_revision === revision ? JSON.parse(String(row.candidates)) as DiscoveredIcon[] : undefined;
  const ttl = item.sourceMode === "live" ? 60_000 : 24 * 60 * 60_000;
  if (!rescan && cached && Date.now() - Number(row?.checked_at) < ttl) return cached;
  const key = namespace + ":" + id + ":" + revision;
  if (!pending.has(key)) {
    if (pending.size >= 3) {
      if (rescan) throw new Error("Icon discovery is busy. Try again in a moment.");
      return cached ?? [];
    }
    const work = (async () => {
      try {
        const selection = item.sourceMode === "live" ? withStore(store => projectSelection(store, id)) : undefined;
        const icons = await automatic(item, selection, remote) ?? [];
        const current = iconState(token, id);
        if (!current || revisionOf(current.item) !== revision ||
          (remote && (!current.remote || current.remote.state === "revoked" || current.remote.installation !== remote.installation))) return [];
        withStore(store => store.run("INSERT INTO project_appearance(workspace_id,auto_revision,checked_at,candidates) VALUES (?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET auto_revision=excluded.auto_revision,checked_at=excluded.checked_at,candidates=excluded.candidates,auto_image=NULL",
          id, revision, Date.now(), JSON.stringify(icons)));
        return icons;
      } catch (error) { if (rescan) throw error; return cached ?? []; }
    })().finally(() => pending.delete(key));
    pending.set(key, work);
  }
  const icons = await pending.get(key)!;
  const current = iconState(token, id, rescan);
  return current && revisionOf(current.item) === revision &&
    (!remote || (current.remote && current.remote.state !== "revoked" && current.remote.installation === remote.installation)) ? icons : [];
}

export async function projectIconDetails(token: string | undefined, id: string, rescan = false) {
  const candidates = await refresh(token, id, rescan);
  const current = iconState(token, id, rescan);
  const selected = current?.item.iconMode === "image" && current.row?.selected_source
    ? { path: String(current.row.selected_source), reason: String(current.row.selected_reason) } : null;
  return { candidates, selected };
}

export async function projectIcon(token: string | undefined, id: string) {
  const info = iconState(token, id);
  if (!info) return null;
  if (info.item.iconMode === "image") return info.row?.custom_image as unknown as Uint8Array | null;
  if (info.item.iconMode && info.item.iconMode !== "automatic") return null;
  const [first] = await refresh(token, id);
  const current = iconState(token, id);
  if (!current) return null;
  if (current.item.iconMode === "image") return current.row?.custom_image as unknown as Uint8Array | null;
  return first && (!current.item.iconMode || current.item.iconMode === "automatic") ? Buffer.from(first.png, "base64") : null;
}
