import { createHash } from "node:crypto";
import { entityId, extract } from "./analyze.ts";
import type { DependencyFile, IndexedFile } from "./analyze.ts";
import { decodeSource } from "./git.ts";
import { readLocalCandidate } from "./local-source.ts";
import type { LocalCandidate } from "./local-source.ts";

export type ParsedFile = {
  file: LocalCandidate; blob?: string; content?: string; index?: IndexedFile; dependency?: DependencyFile;
  /** Stable entity IDs for index.findings, in order, so publication can insert entities with set-based SQL. */
  entities?: string[];
};

/**
 * Reads, hashes and extracts one batch. Used by parser workers and in-process for small refreshes. Live folders are read
 * here; other providers pass the bytes they acquired. A Git commit keeps its blob IDs and cites the commit, so evidence
 * stays in immutable Git objects; other sources are content-addressed and get their snapshot ID at publication.
 */
export function parseFiles(root: string, workspace: string, batch: LocalCandidate[], contents?: Uint8Array[], commit: string | null = null): ParsedFile[] {
  return batch.map((file, position): ParsedFile => {
    const bytes = contents ? contents[position] : readLocalCandidate(root, file);
    const content = decodeSource(bytes);
    if (content === undefined) return { file };
    const blob = commit ? file.signature : createHash("sha256").update(bytes).digest("hex");
    const index = commit ? extract({ path: file.path, size: file.size, blob }, content, commit)
      : extract({ path: file.path, size: file.size, blob }, content, null, "pending");
    if (JSON.stringify(index).length > 512 * 1024) throw new Error(`One file produced too much analysis data: ${file.path}. Narrow the indexing scope.`);
    return { file, blob, content, index, entities: index.findings.map(finding => entityId(workspace, finding.key)),
      dependency: { path: file.path, imports: index.imports, config: index.config, findings: index.findings.map(({ key }) => ({ key })) } };
  });
}
