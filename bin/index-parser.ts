import { parentPort, workerData } from "node:worker_threads";
import { parseFiles } from "../core/index-parse.ts";
import type { ParsedFile } from "../core/index-parse.ts";
import type { LocalCandidate } from "../core/local-source.ts";

export type { ParsedFile };
export type ParseReply = { files: ParsedFile[] } | { error: string };
const { root, workspace, commit } = workerData as { root: string; workspace: string; commit: string | null };

parentPort!.on("message", ({ batch, contents }: { batch: LocalCandidate[]; contents?: Uint8Array[] }) => {
  try {
    parentPort!.postMessage({ files: parseFiles(root, workspace, batch, contents, commit) } satisfies ParseReply);
  } catch (error) {
    const message = error instanceof Error && !(error as NodeJS.ErrnoException).code ? error.message : "A source file disappeared or became unreadable. Retry to refresh the manifest.";
    parentPort!.postMessage({ error: message } satisfies ParseReply);
  }
});
