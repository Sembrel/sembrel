import type { GitFile } from "./git.ts";
import { readBlobs, snapshot } from "./git.ts";

export type SourceRevision = { commit: string; snapshot?: never } | { commit: null; snapshot: string };
export type SourceIndex = SourceRevision & {
  files: GitFile[];
  read: (files: GitFile[]) => Map<string, string>;
};

export function committedSource(path: string) {
  const { repo, commit, files } = snapshot(path);
  return { repo, commit, snapshot: undefined, files, read: (changed: GitFile[]) => readBlobs(repo, changed) };
}
