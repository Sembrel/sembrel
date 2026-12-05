import { createHash, randomUUID } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import { connect, entityId, extract, extractorVersion } from "./analyze.ts";
import type { IndexedFile } from "./analyze.ts";
import { readBlobs, blobSize } from "./git.ts";
import type { GitFile } from "./git.ts";
import { currentLocalFile, liveSource, localName, localSelection } from "./local-source.ts";
import type { LocalSelection } from "./local-source.ts";
import { concerns, evidenceOnly, kinds, searchKnowledge } from "./model.ts";
import type { Entity, Finding, Proposal, Source, Workspace } from "./model.ts";
import { sampleFiles } from "./sample.ts";
import { committedSource } from "./source.ts";
import type { SourceIndex } from "./source.ts";
import type { Store } from "./store.ts";
import { record } from "./usage.ts";
import { activeEnrichmentRun, pendingReviewCounts, requireDraftReview } from "./review-records.ts";

export const idInput = z.string().min(1).max(100);
const nameInput = z.string().trim().min(1).max(120);
const textInput = z.string().trim().max(8_000);
export const categoryInput = z.enum(concerns).nullable();
const fields = {
  name: nameInput,
  description: textInput,
  expected: textInput,
  parentId: idInput.nullable(),
  category: categoryInput.optional(),
};
export const entityEdit = z.object({ ...fields, version: z.number().int().positive() });
export const entityCreate = z.object({ ...fields, kind: z.enum(kinds) });
export const agentPatch = z.object({ description: textInput.optional(), expected: textInput.optional() })
  .refine(patch => patch.description !== undefined || patch.expected !== undefined, "Provide an intended behavior or description.");

const time = () => new Date().toISOString();

export function createWorkspace(store: Store, name: string, repo: string | null, demo = false, team = "local", id = randomUUID() as string) {
  if (!store.get("SELECT 1 FROM teams WHERE id=?", team)) throw new Error("Workspace not found.");
  store.run("INSERT INTO workspaces (id,name,repo,demo,team_id) VALUES (?,?,?,?,?)", id, name, repo, Number(demo), team);
  return store.workspace(id);
}

/** Permanently removes one repository's product model and dependent records. Callers authorize and confirm first. */
export function purgeWorkspace(store: Store, workspace: string) {
  store.run("PRAGMA secure_delete=ON");
  for (const table of ["semantic_claims", "relationships", "proposals", "revisions", "file_index", "sync_runs", "capture_proposals",
    "work_records", "semantic_runs", "mcp_credentials", "verification_records", "enrichment_runs", "issue_links", "issue_changes",
    "milestones", "feedback"]) {
    store.run(`DELETE FROM ${table} WHERE workspace_id=?`, workspace);
  }
  store.run("UPDATE entities SET parent_id=NULL WHERE workspace_id=?", workspace);
  store.run("DELETE FROM entities WHERE workspace_id=?", workspace);
  store.run("DELETE FROM github_repositories WHERE workspace_id=?", workspace);
  store.run("DELETE FROM workspaces WHERE id=?", workspace);
}

export function inferred(workspace: string, finding: Finding): Entity {
  return {
    id: entityId(workspace, finding.key), kind: finding.kind, name: finding.name, observed: finding.observed,
    sources: finding.sources, expected: "", description: "", verification: "inferred", parentId: null, version: 1, updatedAt: time(),
  };
}

function revised(entity: Entity, fields: Partial<Entity> = {}): Entity {
  return { ...entity, ...fields, version: entity.version + 1, updatedAt: time() };
}

function updateGraph(store: Store, workspace: string, files: IndexedFile[]) {
  const current = connect(files);
  store.run("DELETE FROM relationships WHERE workspace_id=? AND origin='observed'", workspace);
  for (const edge of current) {
    const from = entityId(workspace, edge.from);
    const to = entityId(workspace, edge.to);
    store.run("INSERT OR IGNORE INTO relationships VALUES (?,?,?,?, 'observed')", workspace, from, to, edge.label);
  }
}

export function importRepo(store: Store, input: { path: string; name?: string; team?: string }, authorize = () => {}) {
  const path = z.string().trim().min(1).max(2_048).parse(input.path);
  const name = nameInput.optional().parse(input.name);
  const team = input.team ?? "local";
  const next = committedSource(path);
  const existing = store.workspaces().find(workspace => workspace.repo === next.repo);
  if (existing && existing.team !== team) throw new Error("This checkout is already imported into another workspace.");
  if (existing) return existing;
  const indexed = materialize(next).indexed;
  return store.transaction(() => {
    authorize();
    const imported = store.workspaces().find(workspace => workspace.repo === next.repo);
    if (imported && imported.team !== team) throw new Error("This checkout is already imported into another workspace.");
    if (imported) return imported;
    const workspace = createWorkspace(store, name ?? basename(next.repo).slice(0, 120), next.repo, false, team);
    record(store, team, "analysis.files", indexed.length);
    applyIndex(store, workspace.id, indexed, new Set(indexed.map(file => file.path)), next.commit, true);
    return store.workspace(workspace.id);
  });
}

export function openLiveProject(store: Store, input: { paths: string[]; name?: string; team?: string }, authorize = () => {}) {
  const selection = localSelection(input.paths);
  const team = input.team ?? "local";
  const name = nameInput.optional().parse(input.name) ?? localName(selection).slice(0, 120);
  const selectedFiles = selection.files ? JSON.stringify(selection) : null;
  const existing = () => {
    const row = selectedFiles ? store.get("SELECT id FROM workspaces WHERE source_files=?", selectedFiles)
      : store.get("SELECT id FROM workspaces WHERE repo=?", selection.root);
    const project = row ? store.workspace(String(row.id)) : undefined;
    if (project && project.team !== team) throw new Error("This location is already open in another workspace.");
    return project;
  };
  const prior = existing();
  // Reopening a committed checkout leaves its source mode to the repository administrator.
  if (prior) return prior;
  return importContent(store, { name, team, repo: selectedFiles ? null : selection.root, selection: selectedFiles, mode: "live" },
    liveSource(selection), authorize, existing);
}

export function importContent(store: Store, input: { name: string; team: string; repo?: string | null; selection?: string | null; mode: "live" | "archive" },
  next: SourceIndex, authorize: () => void, existing?: () => ReturnType<Store["workspace"]> | undefined) {
  if (!next.snapshot || !next.files.length) throw new Error("No supported source files were found. Check the selection and ignore rules.");
  const { plan, blobs, indexed } = materialize(next);
  return store.transaction(() => {
    authorize();
    const reopened = existing?.();
    if (reopened) return reopened;
    const workspace = createWorkspace(store, nameInput.parse(input.name), input.repo ?? null, false, input.team);
    store.run("UPDATE workspaces SET source_mode=?, source_files=? WHERE id=?", input.mode, input.selection ?? null, workspace.id);
    retainEvidence(store, workspace.id, blobs);
    applyIndex(store, workspace.id, indexed, plan.changed, null, true, undefined, next.snapshot);
    record(store, input.team, "analysis.files", indexed.length);
    return store.workspace(workspace.id);
  });
}

export function projectSelection(store: Store, workspaceId: string): LocalSelection {
  const workspace = store.workspace(workspaceId);
  const files = store.get("SELECT source_files FROM workspaces WHERE id=?", workspaceId)?.source_files;
  if (typeof files === "string") return JSON.parse(files) as LocalSelection;
  if (!workspace.repo) throw new Error("This project has no connected local location.");
  return { root: workspace.repo };
}

export function applyIndex(store: Store, workspace: string, files: IndexedFile[], changed: Set<string>, commit: string | null, initial: boolean,
  previous?: Map<string, IndexedFile>, snapshot?: string) {
  const findings = new Map(files.flatMap(file => file.findings.map(finding => [finding.key, finding] as const)));
  const entities = new Map(store.entities(workspace, true).map(entity => [entity.id, entity]));
  const repositoryProposals = new Map(store.proposals(workspace)
    .filter(proposal => proposal.origin === "repository" && proposal.status === "pending")
    .map(proposal => [proposal.entityId, proposal]));
  const cosmetic = new Set(files.filter(file => file.printedCode && changed.has(file.path) &&
    previous?.get(file.path)?.printedCode === file.printedCode).map(file => file.path));

  for (const [key, finding] of findings) {
    if (!entities.has(entityId(workspace, key))) {
      store.writeEntity(workspace, inferred(workspace, finding), initial ? "Repository import" : "New repository finding", key);
    }
  }
  const extracted = store.all("SELECT id, extractor_key FROM entities WHERE workspace_id=? AND extractor_key IS NOT NULL", workspace);
  for (const row of extracted) {
    const entity = entities.get(String(row.id));
    // Archived knowledge stays archived; people restore it explicitly if it matters again.
    if (!entity || entity.archivedAt) continue;
    const finding = findings.get(String(row.extractor_key));
    const pending = repositoryProposals.get(entity.id);
    if (!finding && !entity.sources.some(source => changed.has(source.path)) && !pending) continue;
    observeFinding(store, workspace, entity, finding, pending, snapshot ?? commit!, changed,
      source => cosmetic.has(source.path) ? previous?.get(source.path)?.blob : undefined);
  }

  for (const path of changed) store.run("DELETE FROM file_index WHERE workspace_id=? AND path=?", workspace, path);
  for (const file of files) {
    if (changed.has(file.path)) {
      store.run("INSERT INTO file_index VALUES (?,?,?,?)", workspace, file.path, file.blob, JSON.stringify(file));
    }
  }
  updateGraph(store, workspace, files);
  const timestamp = time();
  store.run("UPDATE workspaces SET commit_id=?, source_snapshot=?, synced_at=? WHERE id=?", commit, snapshot ?? null, timestamp, workspace);
  store.run("INSERT INTO sync_runs (workspace_id,revision_id,changed,indexed,created_at,content_snapshot) VALUES (?,?,?,?,?,?)",
    workspace, snapshot ?? commit!, changed.size, files.length, timestamp, Number(Boolean(snapshot)));
}

/** Update extracted observations through the same review path for committed and staged local snapshots. */
export function observeFinding(store: Store, workspace: string, entity: Entity, finding: Finding | undefined,
  pending: Proposal | undefined, revision: string, changed: Set<string>, cosmeticBlob: (source: Entity["sources"][number]) => string | undefined) {
    if (entity.archivedAt) return;
    const observed = finding?.observed ?? "The previous finding is no longer present in the indexed snapshot.";
    const sources = finding?.sources ?? [];
    const before = entity.sources.map(({ path, line, blob }) => [path, line, blob]);
    const after = sources.map(({ path, line, blob }) => [path, line, blob]);
    const differs = observed !== entity.observed || JSON.stringify(before) !== JSON.stringify(after);
    const sameCode = sources.length > 0 && sources.length === entity.sources.length &&
      sources.every((source, index) => source.path === entity.sources[index].path && source.blob === entity.sources[index].blob);
    if (differs && !pending && sameCode) {
      // Identical source bytes: only extraction changed (an upgrade), so there is no code change to review.
      store.writeEntity(workspace, revised(entity, { observed, sources }), "Observation refreshed by an extractor upgrade; source unchanged");
      return;
    }
    if (differs && !pending && observed === entity.observed && sources.length && sources.length === entity.sources.length &&
      sources.every((source, index) => source.path === entity.sources[index].path && cosmeticBlob(source) === entity.sources[index].blob)) {
      store.writeEntity(workspace, revised(entity, { sources }), "Refreshed evidence after formatting-only change");
      return;
    }
    if (pending && differs && observed === pending.patch.observed &&
      JSON.stringify(sources) === JSON.stringify(pending.patch.sources)) return;
    if (pending) store.run("UPDATE proposals SET status='superseded' WHERE workspace_id=? AND id=?", workspace, pending.id);
    if (!differs || (!sources.some(source => changed.has(source.path)) && !entity.sources.some(source => changed.has(source.path)))) return;
    const summary = !sources.length ? "Previous evidence is missing from this snapshot."
      : observed !== entity.observed ? "The indexed implementation now exposes a different observation."
        : "The supporting source changed; the extractor did not detect a change to the observation.";
    store.queue(workspace, entity, "repository", summary, { observed, sources, revision });
}

export function indexedWorkspace(store: Store, workspaceId: string) {
  return store.transaction(() => ({
    workspace: store.workspace(workspaceId),
    previous: new Map(store.all("SELECT path,data FROM file_index WHERE workspace_id=?", workspaceId)
      .map(row => [String(row.path), JSON.parse(String(row.data)) as IndexedFile])),
  }), false);
}

/** True when some indexed file was produced by an older extractor and should be re-extracted. */
export const outdated = (previous: Map<string, IndexedFile>) => [...previous.values()].some(file => file.extractor !== extractorVersion);

export function planIndex(previous: Map<string, IndexedFile>, files: GitFile[]) {
  const retained = new Set(files.map(file => file.path));
  const updated = files.filter(file => previous.get(file.path)?.blob !== file.blob || previous.get(file.path)?.extractor !== extractorVersion);
  const changed = new Set([...updated.map(file => file.path), ...[...previous.keys()].filter(path => !retained.has(path))]);
  return { updated, changed, extract: (blobs: Map<string, string>, commit: string | null, snapshot?: string) => files.map(file => changed.has(file.path)
    ? extract(file, blobs.get(file.blob), commit, snapshot)
    : previous.get(file.path)!) };
}

function materialize(next: SourceIndex, previous = new Map<string, IndexedFile>()) {
  const plan = planIndex(previous, next.files);
  const blobs = next.read(plan.updated);
  return { plan, blobs, indexed: plan.extract(blobs, next.commit, next.snapshot) };
}

function retainEvidence(store: Store, workspace: string, blobs: Map<string, string>) {
  for (const [blob, text] of blobs) {
    store.run("INSERT OR IGNORE INTO source_blobs (workspace_id,blob,content) VALUES (?,?,?)", workspace, blob, text);
  }
}

export function syncRepo(store: Store, workspaceId: string, options: { live?: boolean; authorize?: () => void } = {}) {
  const { workspace, previous } = indexedWorkspace(store, workspaceId);
  const live = workspace.sourceMode === "live" || options.live === true;
  if (options.live && workspace.sourceMode !== "committed") throw new Error("Only a committed local checkout can switch to live files.");
  const next = live ? liveSource(projectSelection(store, workspaceId)) : committedSource(projectSelection(store, workspaceId).root);
  if ("repo" in next && next.repo !== workspace.repo) throw new Error("The connected repository root has changed.");
  const upgrade = outdated(previous);
  const result = { commit: next.commit, snapshot: next.snapshot ?? null, changed: 0, indexed: next.files.length };
  if (next.commit === workspace.commit && result.snapshot === workspace.snapshot && !upgrade) return result;
  const { plan, blobs, indexed } = materialize(next, previous);
  const committedEvidence = options.live && workspace.repo ? readBlobs(workspace.repo, [...previous.values()]) : null;
  return store.transaction(() => {
    options.authorize?.();
    const latest = store.workspace(workspaceId);
    if (latest.commit === next.commit && (latest.snapshot ?? null) === result.snapshot && !upgrade) return result;
    if (latest.commit !== workspace.commit || latest.snapshot !== workspace.snapshot || latest.syncedAt !== workspace.syncedAt) {
      throw new Error("Another sync completed while this one was running. Run sync again.");
    }
    if (next.snapshot) retainEvidence(store, workspaceId, blobs);
    if (committedEvidence) retainEvidence(store, workspaceId, committedEvidence);
    if (options.live) store.run("UPDATE workspaces SET source_mode='live' WHERE id=?", workspaceId);
    applyIndex(store, workspaceId, indexed, plan.changed, next.commit, false, previous, next.snapshot);
    record(store, latest.team, "sync.runs");
    record(store, latest.team, "analysis.files", plan.updated.length);
    return { ...result, changed: plan.changed.size };
  });
}

export function assertParent(store: Store, workspace: string, id: string, parentId: string | null) {
  const visited = new Set([id]);
  while (parentId) {
    if (visited.has(parentId)) throw new Error("That parent would create a hierarchy cycle.");
    visited.add(parentId);
    parentId = store.entity(workspace, parentId).parentId;
  }
}

export function addEntity(store: Store, workspace: string, input: z.input<typeof entityCreate>) {
  const fields = entityCreate.parse(input);
  return store.transaction(() => {
    store.workspace(workspace);
    const id = randomUUID();
    assertParent(store, workspace, id, fields.parentId);
    const entity: Entity = { ...fields, id, observed: "", sources: [], verification: "unverified", version: 1, updatedAt: time() };
    store.writeEntity(workspace, entity, "Created by a workspace editor");
    return entity;
  });
}

export function editEntity(store: Store, workspace: string, id: string, input: z.input<typeof entityEdit>) {
  const { version, ...input_ } = entityEdit.parse(input);
  return store.transaction(() => {
    const entity = store.entity(workspace, id);
    // An omitted category keeps the current one.
    const fields = { ...input_, category: input_.category === undefined ? entity.category ?? null : input_.category };
    if (entity.version !== version) throw new Error("This entity changed. Reopen it to edit the latest revision.");
    assertParent(store, workspace, id, fields.parentId);
    const meaningChanged = fields.name !== entity.name || fields.description !== entity.description || fields.expected !== entity.expected;
    if (!meaningChanged && fields.parentId === entity.parentId && fields.category === (entity.category ?? null)) return entity;
    const updated = revised(entity, { ...fields, verification: meaningChanged ? "unverified" : entity.verification });
    store.writeEntity(workspace, updated, "Edited by a workspace editor");
    return updated;
  });
}

export function verifyEntity(store: Store, workspace: string, id: string, version: number) {
  return store.transaction(() => {
    const entity = store.entity(workspace, id);
    if (entity.version !== version) throw new Error("This entity changed. Review the latest revision before verifying.");
    if (entity.verification === "verified") return entity;
    const updated = revised(entity, { verification: "verified" });
    store.writeEntity(workspace, updated, "Verified by a workspace editor");
    return updated;
  });
}

export function setLink(store: Store, workspace: string, from: string, to: string, rawLabel: string, remove: boolean) {
  const label = z.string().trim().min(1).max(60).parse(rawLabel);
  if (from === to) throw new Error("Select a different entity to connect.");
  return store.transaction(() => {
    const source = store.entity(workspace, from);
    const target = store.entity(workspace, to);
    const result = remove
      ? store.run("DELETE FROM relationships WHERE workspace_id=? AND source_id=? AND target_id=? AND label=? AND origin='manual'", workspace, from, to, label)
      : store.run("INSERT OR IGNORE INTO relationships VALUES (?,?,?,?, 'manual')", workspace, from, to, label);
    if (result.changes) store.writeEntity(workspace, revised(source), `${remove ? "Removed" : "Added"} ${label} relationship â†’ ${target.name}`);
  });
}

export function propose(store: Store, workspace: string, id: string, summary: string, input: z.input<typeof agentPatch>, actor?: string) {
  const patch = agentPatch.parse(input);
  const reason = z.string().trim().min(1).max(500).parse(summary);
  return store.transaction(() => {
    const entity = store.entity(workspace, id);
    if (Object.entries(patch).every(([key, value]) => entity[key as "description" | "expected"] === value)) {
      throw new Error("The proposal does not change any knowledge fields.");
    }
    const existing = store.proposals(workspace).find(item =>
      item.entityId === id && item.origin === "agent" && item.status === "pending" && item.baseVersion === entity.version &&
      item.summary === reason && JSON.stringify(item.patch) === JSON.stringify(patch));
    if (existing) return existing;
    const result = store.queue(workspace, entity, "agent", reason, patch);
    if (actor) store.run("UPDATE proposals SET agent_actor=?, agent_run_id=? WHERE workspace_id=? AND id=?", actor, activeEnrichmentRun(store, workspace, actor), workspace, result.id);
    return result;
  });
}

export function review(store: Store, workspace: string, id: string, status: "accepted" | "dismissed", editVersion?: number, curated = false) {
  return store.transaction(() => {
    const proposal = store.proposal(workspace, id);
    if (proposal.status === status) return proposal;
    if (proposal.status !== "pending") throw new Error("This proposal is no longer pending.");
    if (!curated) requireDraftReview(store, workspace, "update", id);
    if (editVersion !== undefined && proposal.editVersion !== editVersion) throw new Error("This proposal was edited. Review it again before deciding.");
    if (status === "accepted") {
      const entity = store.entity(workspace, proposal.entityId);
      if (proposal.origin === "agent" && proposal.baseVersion !== entity.version) {
        throw new Error("This agent proposal is based on an older revision. Dismiss it and request a new proposal.");
      }
      const patch: Proposal["patch"] = proposal.origin === "repository"
        ? { observed: proposal.patch.observed, sources: proposal.patch.sources }
        : agentPatch.parse(proposal.patch);
      store.writeEntity(workspace, revised(entity, { ...patch, verification: evidenceOnly(proposal, entity) ? entity.verification : "unverified" }),
        `Accepted ${proposal.origin} proposal: ${proposal.summary}`);
    }
    store.run("UPDATE proposals SET status=?, deferred_until=NULL WHERE workspace_id=? AND id=?", status, workspace, id);
    return store.proposal(workspace, id);
  });
}

export function scheduleProposal(store: Store, workspace: string, id: string, defer: boolean) {
  return store.transaction(() => {
    const proposal = store.proposal(workspace, id);
    if (proposal.status !== "pending") throw new Error("This proposal is no longer pending.");
    store.run("UPDATE proposals SET deferred_until=? WHERE workspace_id=? AND id=?",
      defer ? Date.now() + 24 * 60 * 60 * 1_000 : null, workspace, id);
    return store.proposal(workspace, id);
  });
}

export function editProposal(store: Store, workspace: string, id: string, editVersion: number, input: z.input<typeof agentPatch>) {
  const patch = agentPatch.parse(input);
  return store.transaction(() => {
    const proposal = store.proposal(workspace, id);
    if (proposal.status !== "pending" || proposal.origin !== "agent") throw new Error("Only pending agent proposals can be edited.");
    requireDraftReview(store, workspace, "update", id);
    if (proposal.editVersion !== editVersion) throw new Error("This proposal changed while you were editing.");
    const entity = store.entity(workspace, proposal.entityId);
    if (entity.version !== proposal.baseVersion) throw new Error("This proposal is based on an older entity revision.");
    if (Object.entries(patch).every(([key, value]) => entity[key as "description" | "expected"] === value)) {
      throw new Error("The proposal does not change any knowledge fields.");
    }
    store.run("UPDATE proposals SET original_patch=COALESCE(original_patch,patch), patch=?, edit_version=edit_version+1 WHERE workspace_id=? AND id=?", JSON.stringify(patch), workspace, id);
    return store.proposal(workspace, id);
  });
}
export function seedDemo(store: Store, team = "local") {
  return store.transaction(() => {
    const existing = store.teamWorkspaces(team).find(workspace => workspace.demo);
    if (existing) return existing;
    const workspace = createWorkspace(store, "Fieldnotes", null, true, team);
    const files = Object.entries(sampleFiles).map(([path, text]) =>
      extract({ path, size: Buffer.byteLength(text), blob: createHash("sha256").update(text).digest("hex") }, text, null));
    for (const finding of files.flatMap(file => file.findings)) {
      store.writeEntity(workspace.id, inferred(workspace.id, finding), "Imported sample evidence", finding.key);
    }
    const note = entityId(workspace.id, "module:lib/notes.ts");
    const file = files.find(file => file.path === "lib/notes.ts")!;
    const draft = { id: entityId(workspace.id, "sample:drafts"), kind: "requirement", name: "New notes start as drafts",
      description: "Keep incomplete field observations out of public views.", expected: "Creating a note sets published to false.",
      observed: "The createNote function passes published: false to storage.",
      sources: [{ path: file.path, line: 4, blob: file.blob, commit: null }],
      parentId: note, updatedAt: time(), version: 1, verification: "verified" } satisfies Entity;
    store.writeEntity(workspace.id, draft, "Seeded verified sample requirement");
    const decision = entityId(workspace.id, "doc:docs/decisions/001-private-by-default.md");
    store.run("INSERT INTO relationships VALUES (?,?,?,?, 'manual')", workspace.id, draft.id, decision, "motivated by");
    store.run("INSERT INTO relationships VALUES (?,?,?,?, 'manual')", workspace.id, draft.id, note, "implemented by");
    updateGraph(store, workspace.id, files);
    return workspace;
  });
}

export function evidenceSource(store: Store, workspaceId: string, id: string, index: number, proposalId?: string, version?: number) {
  const workspace = store.workspace(workspaceId);
  const entity = store.entity(workspaceId, id);
  const proposal = proposalId ? store.proposal(workspaceId, proposalId) : null;
  const revision = version === undefined ? undefined : store.get(
    "SELECT snapshot FROM revisions WHERE workspace_id=? AND entity_id=? AND version=?", workspaceId, id, version);
  const sources = proposal ? (proposal.entityId === id ? proposal.patch.sources : undefined) :
    version === undefined ? entity.sources : revision ? (JSON.parse(String(revision.snapshot)) as Entity).sources : undefined;
  const source = sources?.[index];
  if (!source) throw new Error("Evidence not found.");
  return { workspace, source };
}

export function retainedEvidence(store: Store, workspace: string, blob: string) {
  const content = store.get("SELECT content FROM source_blobs WHERE workspace_id=? AND blob=?", workspace, blob)?.content;
  return typeof content === "string" ? content : undefined;
}

export function compareLocalEvidence(store: Store, workspaceId: string, id: string, index: number, proposal?: string, version?: number) {
  const { workspace, source } = evidenceSource(store, workspaceId, id, index, proposal, version);
  if (!["live", "committed"].includes(workspace.sourceMode ?? "")) throw new Error("This evidence has no working-tree file.");
  const file = currentLocalFile(projectSelection(store, workspaceId), source.path);
  const actual = createHash(source.commit && source.blob.length === 40 ? "sha1" : "sha256");
  if (source.commit) actual.update(`blob ${file.bytes.length}\0`);
  return { absolute: file.absolute, same: actual.update(file.bytes).digest("hex") === source.blob, ...evidenceExcerpt(source, file.text) };
}

export function readEvidence(store: Store, workspaceId: string, id: string, index: number, proposalId?: string, version?: number) {
  const { workspace, source } = evidenceSource(store, workspaceId, id, index, proposalId, version);
  return readIndexedEvidence(store, workspace, source);
}

export function readIndexedEvidence(store: Store, workspace: Workspace, source: Source) {
  const content = retainedEvidence(store, workspace.id, source.blob) ?? (source.snapshot ? undefined : workspace.repo
    ? readBlobs(workspace.repo, [{ ...source, size: blobSize(workspace.repo, source.blob) }]).get(source.blob)
    : workspace.demo ? sampleFiles[source.path] : undefined);
  return { ...evidenceExcerpt(source, content), stale: !workspace.demo &&
    store.get("SELECT blob FROM file_index WHERE workspace_id=? AND path=?", workspace.id, source.path)?.blob !== source.blob };
}

export function evidenceExcerpt(source: Entity["sources"][number], content: string | undefined) {
  if (content === undefined) throw new Error("This evidence is unavailable or excluded by the source filters.");
  const lines = content.split(/\r?\n/);
  const start = Math.max(1, source.line - 8);
  return { source, start, lines: lines.slice(start - 1, source.line + 12).map(line => line.slice(0, 500)) };
}

export function locate(store: Store, workspace: string, reference: string, kind?: Entity["kind"]) {
  const entities = store.entities(workspace).filter(entity => !kind || entity.kind === kind);
  const direct = entities.find(entity => entity.id === reference);
  if (direct) return direct;
  const matches = entities.filter(entity => entity.name.toLowerCase() === reference.toLowerCase());
  if (matches.length > 1) throw new Error("The name is ambiguous; use the stable entity ID.");
  if (!matches.length) throw new Error("Knowledge entity not found in this workspace.");
  return matches[0];
}

export function contextForPath(store: Store, workspace: string, path: string) {
  return store.entities(workspace).filter(entity =>
    entity.sources.some(source => source.path === path.replaceAll("\\", "/").replace(/^\.\//, "")));
}

export function impact(store: Store, workspace: string, startIds: string[]) {
  const entities = new Map(store.entities(workspace).map(entity => [entity.id, entity]));
  const relationships = store.relationships(workspace);
  const incoming = new Map<string, string[]>();
  for (const edge of relationships) incoming.set(edge.to, [...(incoming.get(edge.to) ?? []), edge.from]);
  const distance = new Map(startIds.map(id => [id, 0]));
  const queue = [...startIds];
  for (const id of queue) {
    for (const dependent of incoming.get(id) ?? []) {
      if (distance.has(dependent)) continue;
      distance.set(dependent, distance.get(id)! + 1);
      queue.push(dependent);
    }
  }
  return queue.flatMap(id => {
    const entity = entities.get(id);
    return entity ? [{ entity, distance: distance.get(id)! }] : [];
  });
}

export function overview(store: Store, workspace: string) {
  return store.transaction(() => {
    const project = store.workspace(workspace);
    const pendingCounts = pendingReviewCounts(store, workspace);
    const counts = store.all("SELECT kind,count(*) AS total,SUM(verification<>'verified') AS unverified FROM entities WHERE workspace_id=? AND archived_at IS NULL GROUP BY kind", workspace);
    const latestSync = store.get(`SELECT CASE WHEN content_snapshot=0 THEN revision_id END AS 'commit',
      CASE WHEN content_snapshot=1 THEN revision_id END AS snapshot,changed,indexed,created_at AS createdAt
      FROM sync_runs WHERE workspace_id=? ORDER BY id DESC LIMIT 1`, workspace) ?? null;
    return { workspace: project, counts: Object.fromEntries(kinds.map(kind => [kind, Number(counts.find(row => row.kind === kind)?.total ?? 0)])),
      pending: pendingCounts.total, pendingCounts, unverified: counts.reduce((sum,row) => sum + Number(row.unverified),0), latestSync };
  }, false);
}

export function search(store: Store, workspace: string, query: string) {
  return searchKnowledge(store.entities(workspace), query);
}
