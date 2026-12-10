/** A request owns its state changes only until another request or a view change replaces it. */
export class LatestRequest {
  private active?: AbortController;

  begin() {
    this.cancel();
    const controller = new AbortController();
    this.active = controller;
    return controller;
  }

  owns(controller: AbortController) {
    return this.active === controller && !controller.signal.aborted;
  }

  finish(controller: AbortController) {
    if (!this.owns(controller)) return false;
    this.active = undefined;
    return true;
  }

  cancel() {
    this.active?.abort();
    this.active = undefined;
  }
}

export type PublishedRevision = { generation: number | null; sourceRevision?: string };

export function samePublishedRevision(left: PublishedRevision | undefined, right: PublishedRevision | undefined) {
  return typeof left?.generation === 'number' && Number.isFinite(left.generation) &&
    typeof left.sourceRevision === 'string' && left.sourceRevision.length > 0 &&
    left.generation === right?.generation && left.sourceRevision === right.sourceRevision;
}

export function matchesInvestigation(
  response: PublishedRevision & { investigation?: PublishedRevision & { workspace: string; query: string } },
  expected: PublishedRevision & { workspace: string; query: string },
) {
  return samePublishedRevision(response, expected) && samePublishedRevision(response.investigation, response) &&
    response.investigation?.workspace === expected.workspace && response.investigation.query === expected.query;
}

/** Include all cited coordinates so reused rows never retain another source's excerpt. */
export function sourceExcerptKey(workspace: string, source: { path: string; line: number; blob: string }) {
  return JSON.stringify([workspace, source.path, source.line, source.blob]);
}

/** Excerpts are read by path, line and blob, so repeated coordinates (for example a
 * guard and its return on one line) would show the same source twice. Keeps first order. */
export function distinctSources<T extends { path: string; line: number; blob: string }>(sources: readonly T[]): T[] {
  const seen = new Set<string>();
  return sources.filter(source => {
    const key = JSON.stringify([source.path, source.line, source.blob]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
