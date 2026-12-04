import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute } from "node:path";
import { crc32 } from "node:zlib";
import { openPromise } from "yauzl";
import type { Entry, ZipFile } from "yauzl";
import { gitExecutable, maxSourceBytes, resolveRevision } from "./git.ts";
import type { GitHub, Repository } from "./github/client.ts";
import type { DirectoryScope, LocalCandidate, LocalSelection } from "./local-source.ts";
import { discoverLocal, outsideLocalScope, sourcePath } from "./local-source.ts";

/**
 * Where an index job reads source from. Live folders keep their existing JSON shape (no `kind`). Committed Git reads one
 * resolved commit of a local repository, whose objects are immutable evidence. ZIP archives are read entry by entry.
 */
export type GitSelection = { kind: "git"; repo: string; ref: string };
export type ZipSelection = { kind: "zip"; archive: string };
export type IndexSelection = LocalSelection | GitSelection | ZipSelection;
export const isLive = (selection: IndexSelection): selection is LocalSelection => !("kind" in selection);

export interface Provider {
  /** The Git commit evidence will cite, or null for content-addressed snapshots. */
  commit: string | null;
  candidates(scope: DirectoryScope, targeted?: string[]): Iterable<LocalCandidate | null> | AsyncIterable<LocalCandidate | null>;
  /** Content for a batch, or undefined when parser workers read the files themselves (live folders). */
  read?(batch: LocalCandidate[]): Promise<Buffer[]>;
  close(): void;
}

const descendant = (path: string, directory: string) => path === directory || path.startsWith(`${directory}/`);
const inScope = (path: string, scope: DirectoryScope) => !scope.exclude.some(item => descendant(path, item)) &&
  (!scope.include.length || scope.include.some(item => descendant(path, item)));
const validPath = (path: string) => !path.split("/").some(part => !part || part === "." || part === ".." || /[\u0000-\u001f:\\\uFFFD]/.test(part));

export function githubProvider(github: GitHub, token: string, repository: Repository, commit: string, heartbeat: () => void): Provider {
  return {
    commit,
    async *candidates(scope) {
      const paths = new Set<string>();
      const includeDirectory = (path: string) => validPath(path) && !outsideLocalScope(path) &&
        !scope.exclude.some(item => descendant(path, item)) &&
        (!scope.include.length || scope.include.some(item => descendant(path, item) || descendant(item, path)));
      for await (const file of github.tree(token, repository, commit, heartbeat, includeDirectory)) {
        if (!file || !validPath(file.path) || !sourcePath(file.path) || file.size > maxSourceBytes || !inScope(file.path, scope)) {
          yield null;
          continue;
        }
        if (paths.has(file.path)) throw new Error("GitHub returned duplicate paths in the repository tree.");
        paths.add(file.path);
        yield { path: file.path, size: file.size, signature: file.blob };
      }
    },
    async read(batch) {
      const contents = new Map<string, Buffer>();
      const unique = [...new Map(batch.map(file => {
        const key = `${file.signature}:${file.size}`;
        return [key, { key, file }] as const;
      })).values()];
      for (let offset = 0; offset < unique.length; offset += 8) {
        heartbeat();
        const responses = await Promise.allSettled(unique.slice(offset, offset + 8).map(async ({ key, file }) => {
          contents.set(key, await github.blobBytes(token, repository, file.signature, file.size));
        }));
        for (const result of responses) if (result.status === "rejected") throw result.reason;
      }
      return batch.map(file => contents.get(`${file.signature}:${file.size}`)!);
    },
    close() {},
  };
}

const gitEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" });
const gitArgs = (repo: string, args: string[]) => ["-C", repo, "--no-replace-objects", "-c", "core.fsmonitor=false", ...args];

/** Runs a short git command and collects stdout up to a limit. Never runs hooks or repository code. */
export function gitOutput(repo: string, args: string[], limit = 512 * 1024 * 1024) {
  return new Promise<Buffer>((accept, reject) => {
    const child = spawn(/* turbopackIgnore: true */ gitExecutable(), gitArgs(repo, args), { cwd: tmpdir(), windowsHide: true, env: gitEnv() });
    const chunks: Buffer[] = [];
    let length = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      length += chunk.length;
      if (length > limit) { child.kill(); reject(new Error("The repository listing exceeds the scan limit. Select fewer directories.")); }
      else chunks.push(chunk);
    });
    child.stderr.resume();
    child.once("error", error => reject(new Error(`Git could not complete: ${error.message}`)));
    child.once("close", code => code === 0 ? accept(Buffer.concat(chunks, length))
      : reject(new Error("Git could not read that committed repository or revision.")));
  });
}

/** One long-lived `git cat-file --batch` per job; requests are serialized so replies can be parsed in order. */
class BlobReader {
  private child: ChildProcessWithoutNullStreams;
  private buffer = Buffer.alloc(0);
  private waiting?: () => void;
  private failed?: Error;
  constructor(repo: string) {
    this.child = spawn(/* turbopackIgnore: true */ gitExecutable(), gitArgs(repo, ["cat-file", "--batch"]), { cwd: tmpdir(), windowsHide: true, env: gitEnv() });
    this.child.stdout.on("data", (chunk: Buffer) => { this.buffer = Buffer.concat([this.buffer, chunk]); this.waiting?.(); });
    this.child.stderr.resume();
    const fail = () => { this.failed ??= new Error("Git stopped while reading committed source."); this.waiting?.(); };
    this.child.once("error", fail);
    this.child.once("close", fail);
  }
  private async bytes(count: number) {
    while (this.buffer.length < count) {
      if (this.failed) throw this.failed;
      await new Promise<void>(resolve => { this.waiting = resolve; });
      this.waiting = undefined;
    }
    const out = this.buffer.subarray(0, count);
    this.buffer = this.buffer.subarray(count);
    return out;
  }
  private async line() {
    for (;;) {
      const end = this.buffer.indexOf(10);
      if (end >= 0) return (await this.bytes(end + 1)).toString("ascii", 0, end);
      if (this.failed) throw this.failed;
      await new Promise<void>(resolve => { this.waiting = resolve; });
      this.waiting = undefined;
    }
  }
  async read(batch: LocalCandidate[]) {
    this.child.stdin.write(batch.map(file => `${file.signature}\n`).join(""));
    const out: Buffer[] = [];
    for (const file of batch) {
      const header = await this.line();
      if (header !== `${file.signature} blob ${file.size}`) throw new Error("Git returned an incomplete or invalid blob.");
      const data = Buffer.from(await this.bytes(file.size + 1));
      if (data[file.size] !== 10) throw new Error("Git returned an incomplete or invalid blob.");
      out.push(data.subarray(0, file.size));
    }
    return out;
  }
  close() { this.child.stdin.end(); this.child.kill(); }
}

async function gitProvider(selection: GitSelection): Promise<Provider> {
  const { repo, commit } = resolveRevision(selection.repo, selection.ref);
  if (repo !== selection.repo) throw new Error("The connected repository root has changed.");
  const listing = (await gitOutput(repo, ["ls-tree", "-r", "-l", "-z", "--end-of-options", commit])).toString("utf8");
  let reader: BlobReader | undefined;
  return {
    commit,
    *candidates(scope) {
      for (const entry of listing.split("\0")) {
        const match = /^(100644|100755) blob ([a-f0-9]+) +(\d+)\t([\s\S]+)$/.exec(entry);
        if (!match) { if (entry) yield null; continue; }
        const [, , blob, length, path] = match;
        const size = Number(length);
        yield validPath(path) && sourcePath(path) && size <= maxSourceBytes && inScope(path, scope) ? { path, size, signature: blob } : null;
      }
    },
    read(batch) { return (reader ??= new BlobReader(repo)).read(batch); },
    close() { reader?.close(); },
  };
}

/** Lists a ZIP's central directory, then streams entries on demand. No archive-controlled path is opened or extracted. */
async function zipProvider(selection: ZipSelection): Promise<Provider> {
  const path = selection.archive;
  if (!isAbsolute(path) || !/\.zip$/i.test(path)) throw new Error("Choose a ZIP archive.");
  const file = lstatSync(path);
  if (!file.isFile() || file.size > 4 * 1024 ** 3) throw new Error("Choose a regular ZIP file no larger than 4 GiB.");
  let zip: ZipFile;
  try { zip = await openPromise(path, { strictFileNames: true, autoClose: false }); }
  catch { throw new Error("Could not read this ZIP archive. Check its location, permissions, and archive format."); }
  if (zip.entryCount > 500_000) { zip.close(); throw new Error("The ZIP archive exceeds the 500,000-entry limit."); }
  const entries = new Map<string, Entry>();
  return {
    commit: null,
    async *candidates(scope) {
      const names = new Set<string>();
      for await (const item of zip.eachEntry()) {
        const name = item.fileName;
        if (!validPath(name.replace(/\/$/, ""))) throw new Error("The ZIP contains an invalid entry path.");
        const key = name.toLowerCase();
        if (names.has(key)) throw new Error("The ZIP contains duplicate entry paths.");
        names.add(key);
        const type = (item.externalFileAttributes >>> 16) & 0o170000;
        if ((type && type !== 0o100000) || name.endsWith("/") || !sourcePath(name) || item.uncompressedSize > maxSourceBytes || !inScope(name, scope)) {
          yield null;
          continue;
        }
        if (item.isEncrypted()) throw new Error("Encrypted source files in ZIP archives are not supported.");
        entries.set(name, item);
        yield { path: name, size: item.uncompressedSize, signature: `zip:${item.crc32}:${item.uncompressedSize}` };
      }
    },
    async read(batch) {
      const out: Buffer[] = [];
      for (const candidate of batch) {
        const item = entries.get(candidate.path);
        if (!item) throw new Error("A ZIP entry disappeared during indexing. Retry the import.");
        const chunks: Buffer[] = [];
        let length = 0;
        for await (const chunk of await zip.openReadStreamPromise(item) as AsyncIterable<Buffer>) {
          length += chunk.length;
          if (length > maxSourceBytes || length > item.uncompressedSize) throw new Error("A ZIP entry exceeded its declared size.");
          chunks.push(chunk);
        }
        const bytes = Buffer.concat(chunks, length);
        if (length !== item.uncompressedSize || crc32(bytes) !== item.crc32) throw new Error("A ZIP entry failed its integrity check.");
        out.push(bytes);
      }
      return out;
    },
    close() { zip.close(); },
  };
}

/** Scope preview for any provider: counts eligible candidates and bytes from listings alone. */
export async function previewSelection(selection: IndexSelection, scope: DirectoryScope) {
  const provider = await openProvider(selection);
  let files = 0, bytes = 0, excluded = 0;
  const languages = new Set<string>();
  try {
    for await (const file of provider.candidates(scope)) {
      if (!file) { excluded++; continue; }
      files++; bytes += file.size;
      const extension = /\.([^./]+)$/.exec(file.path)?.[1].toLowerCase();
      if (extension) languages.add(extension);
    }
  } finally { provider.close(); }
  return { files, bytes, excluded, languages: [...languages].sort() };
}

export async function openProvider(selection: IndexSelection): Promise<Provider> {
  if (isLive(selection)) return { commit: null, candidates: (scope, targeted) => discoverLocal(selection, scope, targeted), close() {} };
  return selection.kind === "git" ? gitProvider(selection) : zipProvider(selection);
}
