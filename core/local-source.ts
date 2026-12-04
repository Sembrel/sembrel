import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import ignore from "ignore";
import type { Ignore } from "ignore";
import { decodeSource, eligibleFile, excludedPath, indexLimits, maxSourceBytes } from "./git.ts";
import type { GitFile } from "./git.ts";
import type { SourceIndex } from "./source.ts";

export type LocalSelection = { root: string; files?: string[] };
export type SourceScope = { files: number; bytes: number; excluded: number; languages: string[] };
export type DirectoryScope = { include: string[]; exclude: string[] };
const localExcluded = /(?:^|\/)(?:\.cache|\.venv|venv|__pycache__|target|bin\/(?:Debug|Release)|obj|\.idea|\.ssh|\.aws|\.gnupg|\.kube|\.claude|\.codex|\.opencode|\.cursor|\.vscode)(?:\/|$)/i;
export const outsideLocalScope = (path: string) => excludedPath(path) || localExcluded.test(path);
const additional = /\.(?:py|rb|go|rs|java|kt|cs|fs|swift|php|c|cc|cpp|h|hpp|lua|sh|ps1|vue|svelte|html|css|scss|toml)$/i;
const buildFiles = /(?:^|\/)(?:Makefile|CMakeLists\.txt|Dockerfile|go\.mod|Gemfile|Pipfile|pnpm-workspace\.yaml|requirements[^/]*\.txt|gradlew|pom\.xml|[^/]+\.(?:csproj|fsproj))$/i;
export const sourcePath = (path: string) => !/[\u0000-\u001f\\:\uFFFD]/.test(path) && !localExcluded.test(path) &&
  eligibleFile({ path, blob: "", size: 0 }, additional.test(path) || buildFiles.test(path));
const stableOrder = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const within = (root: string, path: string) => {
  const name = relative(root, path);
  return name !== ".." && !name.startsWith(`..${sep}`) && !isAbsolute(name);
};
const canonical = (path: string) => realpathSync.native(path);

/** Resolve the operator's selection once. Subsequent scans refuse links or a retargeted root. */
export function localSelection(paths: string[]): LocalSelection {
  if (!paths.length || paths.length > 200 || paths.some(path => !isAbsolute(path) || path.length > 2048)) {
    throw new Error("Choose an absolute folder path or up to 200 source files.");
  }
  try {
    const selected = [...new Set(paths.map(canonical))].sort(stableOrder);
    if (selected.length === 1 && lstatSync(selected[0]).isDirectory()) {
      if (dirname(selected[0]) === selected[0]) throw new Error("Choose a project folder rather than an entire drive.");
      return { root: selected[0] };
    }
    if (selected.some(path => !lstatSync(path).isFile())) throw new Error("Select files only, or one project folder.");
    let root = dirname(selected[0]);
    while (!selected.every(path => within(root, path))) {
      const parent = dirname(root);
      if (parent === root) throw new Error("Select files on the same drive.");
      root = parent;
    }
    return { root, files: selected.map(path => relative(root, path).split(sep).join("/")) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code) throw new Error("The selected location could not be opened. Check its permissions and that the drive is available.");
    throw error;
  }
}

function safeRead(path: string, limit: number, optional = false, signature?: string) {
  let entry;
  try { entry = lstatSync(path, { bigint: true }); }
  catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (!entry.isFile() || entry.size > limit) return undefined;
  if (signature && signature !== fileSignature(entry)) throw new Error("A source file changed after discovery. Retry to refresh the manifest.");
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = fstatSync(fd, { bigint: true });
    // The canonical path is checked once, after opening: a link or junction anywhere in the path refuses the file
    // before any byte is returned, and the descriptor must be the same file that lstat saw.
    if (!before.isFile() || before.ino !== entry.ino || before.dev !== entry.dev || before.size > limit) {
      throw new Error("A source file was replaced during indexing. Try again.");
    }
    if (canonical(path) !== path) return undefined;
    const bytes = Buffer.allocUnsafe(Number(before.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    const after = fstatSync(fd, { bigint: true });
    if (length !== Number(before.size) || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new Error("A source file changed during indexing. Try again.");
    }
    return bytes.subarray(0, length);
  } finally { closeSync(fd); }
}

const fileSignature = (file: import("node:fs").BigIntStats) => `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
export type LocalCandidate = { path: string; size: number; signature: string };
const relativePath = (path: string) => !/[\u0000-\u001f\\:\uFFFD]/.test(path) && !path.split("/").some(part => !part || part === ".." || part === ".");

export function readLocalCandidate(root: string, file: LocalCandidate) {
  const full = join(/* turbopackIgnore: true */ root, file.path);
  if (!relativePath(file.path) || !sourcePath(file.path) || !within(root, full)) throw new Error("Invalid indexed source path.");
  const bytes = safeRead(full, maxSourceBytes, false, file.signature);
  if (!bytes) throw new Error("A discovered source file is no longer readable. Retry to refresh the manifest.");
  return bytes;
}

// Electron builders commonly keep distributable icons in build/. Other source exclusions still apply.
export const excludedProjectAsset = (path: string) => outsideLocalScope(path.replace(/(^|\/)build(?=\/)/gi, "$1app-assets"));

export function readProjectAsset({ root, files }: LocalSelection, path: string, limit: number) {
  if (!relativePath(path) || excludedProjectAsset(path) || (files && !files.includes(path))) return undefined;
  const absolute = join(/* turbopackIgnore: true */ root, path);
  if (!within(root, absolute) || canonical(root) !== root) return undefined;
  return safeRead(absolute, limit, true);
}

export function currentLocalFile({ root, files }: LocalSelection, path: string) {
  if (!sourcePath(path) || path.split("/").some(part => !part || part === "." || part === "..") ||
      (files && !files.includes(path))) throw new Error("The file is not in this project's authorized source selection.");
  const absolute = join(/* turbopackIgnore: true */ root, path);
  if (!within(root, absolute) || canonical(root) !== root) throw new Error("The original project location is unavailable.");
  const bytes = safeRead(absolute, maxSourceBytes, true);
  const text = bytes && decodeSource(bytes);
  if (!bytes || text === undefined) throw new Error("The current file is missing, linked, or excluded by source filters.");
  return { absolute, bytes, text };
}

type IgnoreScope = { dir: string; rules: Ignore; preferred: Ignore };
const applyIgnore = (rules: Ignore, path: string, excluded: boolean) => {
  const result = rules.test(path);
  return result.ignored || (excluded && !result.unignored);
};
function ignored(scopes: IgnoreScope[], path: string) {
  let excluded = false, preferredExcluded = false;
  for (const { dir, rules, preferred } of scopes) {
    const relative = path.slice(dir.length);
    excluded = applyIgnore(rules, relative, excluded);
    preferredExcluded = applyIgnore(preferred, relative, preferredExcluded);
  }
  return excluded || preferredExcluded;
}

export function contentSource() {
  const limits = indexLimits();
  const files: GitFile[] = [];
  const contents = new Map<string, string>();
  let bytes = 0;
  let excluded = 0;
  const languages = new Set<string>();
  return {
    skip: () => { excluded++; },
    add(path: string, data: Uint8Array) {
      const text = decodeSource(data);
      if (text === undefined) { excluded++; return; }
      const size = data.byteLength;
      bytes += size;
      if (files.length >= limits.files || bytes > limits.mib * 1024 * 1024) {
        throw new Error(`Indexing scope exceeds ${limits.files} files or ${limits.mib} MiB. Open a smaller folder or add exclusions to .sembrelignore. Nothing was saved.`);
      }
      const blob = createHash("sha256").update(data).digest("hex");
      files.push({ path, blob, size });
      contents.set(blob, text);
      const extension = /\.([^./]+)$/.exec(path)?.[1].toLowerCase();
      if (extension && (additional.test(path) || /^[cm]?[jt]sx?$|^sql$|^prisma$/.test(extension))) languages.add(extension);
    },
    finish(): SourceIndex & { scope: SourceScope } {
      files.sort((a, b) => stableOrder(a.path, b.path));
      const snapshot = "sha256:" + createHash("sha256").update(JSON.stringify(files.map(({ path, blob }) => [path, blob]))).digest("hex");
      return { commit: null, snapshot, files, scope: { files: files.length, bytes, excluded, languages: [...languages].sort(stableOrder) },
        read: changed => new Map(changed.map(file => [file.blob, contents.get(file.blob)!])) };
    },
  };
}

/** Yields once per visited entry, including exclusions, so callers can checkpoint without materializing the walk. */
export function* discoverLocal(selection: LocalSelection, scope: DirectoryScope = { include: [], exclude: [] }, targeted?: string[]): Generator<LocalCandidate | null> {
  const { root, files } = selection;
  const descendant = (path: string, directory: string) => path === directory || path.startsWith(`${directory}/`);
  const inScope = (path: string, directory: boolean) => !scope.exclude.some(exclude => descendant(path, exclude)) &&
    (!scope.include.length || scope.include.some(include => descendant(path, include) || (directory && descendant(include, path))));
  const scanFile = (path: string): LocalCandidate | null => {
    const full = join(/* turbopackIgnore: true */ root, path);
    if (!relativePath(path) || !sourcePath(path) || !within(root, full) || !inScope(path, false)) return null;
    try {
      const file = lstatSync(/* turbopackIgnore: true */ full, { bigint: true });
      return file.isFile() && file.size <= maxSourceBytes ? { path, size: Number(file.size), signature: fileSignature(file) } : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  const scopeIn = (full: string, dir: string): IgnoreScope => {
    const rules = ignore({ ignorecase: process.platform === "win32" });
    for (const name of [".gitignore", ".semaignore"]) {
      const text = safeRead(join(/* turbopackIgnore: true */ full, name), maxSourceBytes, true);
      if (text) rules.add(text.toString("utf8"));
    }
    const preferred = ignore({ ignorecase: process.platform === "win32" });
    const text = safeRead(join(/* turbopackIgnore: true */ full, ".sembrelignore"), maxSourceBytes, true);
    if (text) preferred.add(text.toString("utf8"));
    return { dir, rules, preferred };
  };
  // Targeted paths apply the same directory, link and ignore rules a walk would, reading only their ancestors.
  const ancestors = new Map<string, IgnoreScope[] | null>();
  const scopesFor = (dir: string): IgnoreScope[] | null => {
    let result = ancestors.get(dir);
    if (result !== undefined) return result;
    const full = resolve(/* turbopackIgnore: true */ root, dir);
    try {
      if (!dir) result = [scopeIn(full, dir)];
      else {
        const name = dir.slice(0, -1), parent = scopesFor(dir.slice(0, name.lastIndexOf("/") + 1));
        result = !parent || !relativePath(name) || outsideLocalScope(name) || !inScope(name, true) || ignored(parent, dir) ||
          canonical(full) !== full ? null : [...parent, scopeIn(full, dir)];
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      result = null;
    }
    ancestors.set(dir, result);
    return result;
  };
  let visited = 0;
  function* walk(dir: string, inherited: IgnoreScope[], depth: number): Generator<LocalCandidate | null> {
    const full = resolve(/* turbopackIgnore: true */ root, dir);
    if (canonical(full) !== full) { yield null; return; }
    if (depth > 64) throw new Error("The directory nesting exceeds the 64-level scan limit. Open a narrower folder.");
    const scopes = [...inherited, scopeIn(full, dir)];
    const listing = opendirSync(/* turbopackIgnore: true */ full);
    try {
      for (let entry = listing.readSync(); entry; entry = listing.readSync()) {
        if (++visited > 2_000_000) throw new Error("The folder exceeds the two-million-entry scan limit. Select fewer directories or add exclusions.");
        const path = dir + entry.name;
        if (!relativePath(path) || outsideLocalScope(path) || !inScope(path, entry.isDirectory()) ||
          ignored(scopes, entry.isDirectory() ? `${path}/` : path)) { yield null; continue; }
        if (entry.isDirectory()) yield* walk(`${path}/`, scopes, depth + 1);
        else yield entry.isFile() ? scanFile(path) : null;
      }
    } finally { listing.closeSync(); }
  }
  try {
    if (canonical(root) !== root || !lstatSync(root).isDirectory()) throw new Error("The project root changed. Reopen its location in Sembrel.");
    if (files) { for (const path of targeted ? targeted.filter(path => files.includes(path)) : files) yield scanFile(path); }
    else if (targeted) {
      for (const path of targeted) {
        const scopes = relativePath(path) && !outsideLocalScope(path) ? scopesFor(path.slice(0, path.lastIndexOf("/") + 1)) : null;
        yield scopes && !ignored(scopes, path) ? scanFile(path) : null;
      }
    } else yield* walk("", [], 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code) {
      throw new Error("Could not finish scanning the project. Check that the folder and files are available and readable, then retry.");
    }
    throw error;
  }
}

/** Whether a project-relative path is a file, a directory (a structural change) or missing. Links count as other. */
export function localPathKind(root: string, path: string): "file" | "directory" | "missing" | "other" {
  if (!relativePath(path)) return "other";
  try {
    const entry = lstatSync(join(/* turbopackIgnore: true */ root, path));
    return entry.isFile() ? "file" : entry.isDirectory() ? "directory" : "other";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return "missing";
    throw error;
  }
}

export function liveSource(selection: LocalSelection) {
  const source = contentSource();
  for (const file of discoverLocal(selection)) {
    if (!file) { source.skip(); continue; }
    const bytes = safeRead(join(/* turbopackIgnore: true */ selection.root, file.path), maxSourceBytes, true);
    if (bytes) source.add(file.path, bytes); else source.skip();
  }
  return source.finish();
}

export function previewLocal(selection: LocalSelection, scope: DirectoryScope): SourceScope {
  let files = 0, bytes = 0, excluded = 0;
  const languages = new Set<string>();
  for (const file of discoverLocal(selection, scope)) {
    if (!file) { excluded++; continue; }
    files++; bytes += file.size;
    const extension = /\.([^./]+)$/.exec(file.path)?.[1].toLowerCase();
    if (extension) languages.add(extension);
  }
  return { files, bytes, excluded, languages: [...languages].sort() };
}

export function localName({ root, files }: LocalSelection) {
  return files?.length === 1 ? basename(files[0]) : basename(root) || "Selected files";
}
