import { knowledgeHistory, undoKnowledge } from "../../../core/knowledge-operations.ts";
import { protectKnowledge } from "../../../core/knowledge-protection.ts";
import { enrichmentRuns } from "../../../core/enrichment.ts";
import { pendingReviewCounts } from "../../../core/review-records.ts";
import { acceptEvidenceUpdates, curateInput, curateProposal, leaseProposalEdit, readProposalEvidence } from "../../../core/curation.ts";
import { workspaceInvestigationRequest, workspaceKnowledgeCoverage } from "../../../core/coverage.ts";
import { briefingBudgetInput } from "../../../core/briefing.ts";
import { inspectSource, inspectSourceInput } from "../../../core/knowledge-inspection.ts";
import { controlIntelligence } from "../../../core/intelligence-state.ts";
import { briefingWithIntelligence, inspectIntelligence, intelligenceInput } from "../../../core/intelligence-synthesis.ts";
import { handoffStatus, sessionContext, sessionReadInput } from "../../../core/session-input.ts";
import { deleteHandoff, deleteSession, updateHandoff } from "../../../core/sessions.ts";
import { cachedProjectIcons, projectIconDetails } from "../../../core/project-icons.ts";
import { appearanceModes } from "../../../core/project-identity.ts";
import { normalizeProjectIcon, uploadIconLimit } from "../../../core/project-icon-image.ts";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import { graphTileLimit } from "../../../core/graph-delivery.ts";
import { kinds } from "../../../core/model.ts";
import { acceptInvitation, AccessError, audit, authorizeRepository, authorizeTeam, createSession, createTeam, deleteAccount, deleteTeam,
  endSession, invite, localOperatorId, removeMember, renameTeam, revokeInvitation, roles, sessionUser, setRole, teamName } from "../../../core/accounts.ts";
import type { Role, User } from "../../../core/accounts.ts";
import { keyMatches, sessionCookie } from "../../../core/auth.ts";
import { captureProposal, reviewCapture } from "../../../core/capture.ts";
import { mode } from "../../../core/config.ts";
import { GitHub, githubConfig } from "../../../core/github/client.ts";
import { flowCookie, identityCookie } from "../../../core/github/oauth.ts";
import { configureGitHubIndex, connection, githubEvidence } from "../../../core/github/repositories.ts";
import { clientAddress, errorResponse, failure, guardMutation, json, readJson, sessionCookieOptions, sessionToken, setCookie } from "../../../core/http.ts";
import { credentialDays, credentialName, credentialOwner, credentialScope, issueCredential, remoteMcpUrl, revokeCredential } from "../../../core/mcp-access.ts";
import { allow } from "../../../core/rate-limit.ts";
import { analyzePublicObservation, reviewInterpretation } from "../../../core/semantic.ts";
import { addEntity, agentPatch, compareLocalEvidence, editEntity, editProposal, entityCreate, entityEdit, idInput, projectSelection, purgeWorkspace, readEvidence,
  review, scheduleProposal, seedDemo, setLink, verifyEntity } from "../../../core/service.ts";
import { databasePath, Store, withStore } from "../../../core/store.ts";
import { semanticQuery } from "../../../core/embeddings.ts";
const semanticModelIds = ["bge-small-en-v1.5", "all-minilm-l6-v2", "jina-embeddings-v2-base-code"] as const;
import type { SemanticQuery } from "../../../core/embeddings.ts";
import { budgetInput, taskInput, workspaceTaskContext } from "../../../core/task-context.ts";
import { changeImpact } from "../../../core/change-impact.ts";
import { closeEnrichment } from "../../../core/enrichment.ts";
import { archiveEntity, bulkInput, bulkReview, mergeEntities } from "../../../core/lifecycle.ts";
import { connectLinear, disconnectLinear, issueContext, issueKnowledge, Linear, linearCredential, linearKey, linkIssue,
  proposeIssueRequirement, saveIssue, unshareIssue } from "../../../core/linear.ts";
import { ingestReport, manualInput, recordVerification, reportInput } from "../../../core/verification.ts";
import { runLocalIndex } from "../../../core/local-index.ts";
import { localStatus, pauseLocal } from "../../../core/local-watch.ts";
import { agentInventory, agentLaunch, applyAgent, localClients, previewAgent } from "../../../core/local-agents.ts";
import { installedEditors, openLocalEditor, revealLocal } from "../../../core/local-editor.ts";
import { currentLocalFile, localSelection } from "../../../core/local-source.ts";
import { controlIndex, enqueueIndex, enqueueRefresh, indexJob, projectIndexSettings, settingsInput } from "../../../core/index-jobs.ts";

const workspace = idInput;
const team = idInput;
const role = z.enum(roles);
const linearId = z.string().uuid();
const linearCursor = z.string().max(1024).optional();
const pathInput = z.string().min(1).max(2048);
const pathsInput = z.array(pathInput).min(1).max(200);
const localAgentChange = { workspace, client: z.enum(localClients), operation: z.enum(["connect", "permissions", "disconnect", "repair", "rollback"]), readOnly: z.boolean(),
  fullAccess: z.object({ durationMinutes: z.union([z.literal(60), z.literal(480), z.literal(1440), z.null()]) }).optional() };
const citationInput = { workspace, id: idInput, index: z.number().int().nonnegative(), proposal: idInput.optional(), version: z.number().int().positive().optional() };
const graphKind = z.enum(["all", ...kinds]);
const graphOrigin = z.enum(["observed", "manual"]);
const graphFilters = z.object({ kind: graphKind, label: z.string().max(60).nullable(), origin: z.union([z.literal("all"), graphOrigin]) });
const graphQuery = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tiles"), tiles: z.array(z.object({ a: z.number().int().min(0).max(100_000),
    x: z.number().int().min(0).max(100_000), y: z.number().int().min(0).max(100_000) })).min(1).max(graphTileLimit) }),
  z.object({ kind: z.literal("area"), id: z.string().min(1).max(300), page: z.number().int().min(0).max(20_000), filter: graphKind }),
  z.object({ kind: z.literal("bundles"), filters: graphFilters }),
  z.object({ kind: z.literal("concept"), id: idInput, filters: graphFilters }),
  z.object({ kind: z.literal("focus"), id: idInput, hops: z.union([z.literal(1), z.literal(2)]),
    direction: z.enum(["in", "out", "both"]), expanded: z.array(idInput).max(5), filters: graphFilters }),
  z.object({ kind: z.literal("path"), from: idInput, to: idInput, filters: graphFilters }),
  z.object({ kind: z.literal("relationship"), edge: z.object({ from: idInput, to: idInput, label: z.string().max(60), origin: graphOrigin }) }),
]);
const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("knowledge-coverage"), workspace, focus: idInput.optional() }),
  z.object({ action: z.literal("project-briefing"), workspace, budget: briefingBudgetInput.optional() }),
  z.object({ action: z.literal("code-intelligence-control"), workspace, operation: z.enum(["pause", "resume", "cancel", "retry"]) }),
  z.object({ action: z.literal("code-intelligence-source"), workspace, query: inspectSourceInput }),
  z.object({ action: z.literal("code-intelligence"), workspace, query: intelligenceInput }),
  z.object({ action: z.literal("session-context"), workspace, query: sessionReadInput }),
  z.object({ action: z.literal("handoff-status"), workspace, id: idInput, status: handoffStatus, version: z.number().int().positive() }),
  z.object({ action: z.literal("handoff-delete"), workspace, id: idInput }),
  z.object({ action: z.literal("session-delete"), workspace, id: idInput }),
  z.object({ action: z.literal("login"), key: z.string().min(1).max(256) }),
  z.object({ action: z.literal("logout") }),
  z.object({ action: z.literal("demo"), team }),
  z.object({ action: z.literal("import"), team, path: pathInput, name: z.string().optional(),
    source: z.enum(["live", "committed", "archive"]).default("live") }),
  z.object({ action: z.literal("import-selection"), team, paths: pathsInput, source: z.enum(["live", "archive"]) }),
  z.object({ action: z.literal("queue-index"), team, paths: pathsInput, settings: settingsInput.optional(),
    source: z.enum(["live", "committed", "archive"]).optional(), ref: z.string().trim().min(1).max(200).optional() }),
  z.object({ action: z.literal("index-status"), job: idInput }),
  z.object({ action: z.literal("index-control"), job: idInput, operation: z.enum(["pause", "resume", "cancel"]), settings: settingsInput.optional() }),
  z.object({ action: z.literal("preview-selection"), team, paths: pathsInput, source: z.enum(["live", "committed", "archive"]),
    ref: z.string().trim().min(1).max(200).optional(), settings: settingsInput.optional() }),
  z.object({ action: z.literal("pick-local"), team, kind: z.enum(["folder", "file", "files", "archive"]) }),
  z.object({ action: z.literal("enable-live"), workspace }),
  z.object({ action: z.literal("local-status"), workspace }),
  z.object({ action: z.literal("pause-local"), workspace, paused: z.boolean() }),
  z.object({ action: z.literal("sync"), workspace }),
  z.object({ action: z.literal("index-preferences"), workspace, settings: settingsInput }),
  z.object({ action: z.literal("create"), workspace, fields: entityCreate }),
  z.object({ action: z.literal("edit"), workspace, id: idInput, fields: entityEdit }),
  z.object({ action: z.literal("verify"), workspace, id: idInput, version: z.number().int().positive() }),
  z.object({ action: z.literal("link"), workspace, id: idInput, target: idInput, label: z.string().max(60), remove: z.boolean() }),
  z.object({ action: z.literal("review"), workspace, id: idInput, status: z.enum(["accepted", "dismissed"]), editVersion: z.number().int().nonnegative() }),
  z.object({ action: z.literal("schedule-proposal"), workspace, id: idInput, defer: z.boolean() }),
  z.object({ action: z.literal("edit-proposal"), workspace, id: idInput, editVersion: z.number().int().nonnegative(), patch: agentPatch }),
  z.object({ action: z.literal("delegated-history"), workspace, id: idInput.optional(), client: idInput.optional(), session: idInput.optional(),
    run: idInput.optional(), operation: idInput.optional(), since: z.number().int().nonnegative().optional(), offset: z.number().int().min(0).max(10000).optional() }),
  z.object({ action: z.literal("delegated-status"), workspace }),
  z.object({ action: z.literal("protect-concept"), workspace, id: idInput, enabled: z.boolean() }),
  z.object({ action: z.literal("undo-delegated"), workspace, id: idInput, ordinal: z.number().int().min(0).max(11), reason: z.string().trim().min(8).max(500) }),
  z.object({ action: z.literal("lease-review"), workspace, id: idInput, kind: curateInput.shape.kind,
    lease: z.string().uuid().optional(), release: z.boolean().optional() }),
  z.object({ action: z.literal("curate-proposal"), workspace, fields: curateInput }),
  z.object({ action: z.literal("proposal-evidence"), workspace, kind: curateInput.shape.kind, id: idInput,
    index: z.number().int().nonnegative().max(40), reviewed: z.boolean() }),
  z.object({ action: z.literal("accept-evidence-updates"), workspace, items: bulkInput.shape.proposals }),
  z.object({ action: z.literal("review-capture"), workspace, id: idInput, accept: z.boolean() }),
  z.object({ action: z.literal("evidence"), ...citationInput }),
  z.object({ action: z.literal("local-source"), ...citationInput, operation: z.enum(["compare", "reveal", "code", "cursor"]) }),
  z.object({ action: z.literal("reveal-project"), workspace }),
  z.object({ action: z.literal("semantic"), workspace, id: idInput }),
  z.object({ action: z.literal("semantic-review"), workspace, id: idInput, claim: idInput, status: z.enum(["accepted", "dismissed"]) }),
  z.object({ action: z.literal("task"), workspace, task: taskInput, budget: budgetInput.optional(), explain: z.boolean().optional(), sibling: workspace.optional() }),
  z.object({ action: z.literal("change-impact"), workspace, value: z.string().trim().min(1).max(2048), type: z.enum(["path", "entity"]) }),
  z.object({ action: z.literal("knowledge-find"), workspace, query: z.string().max(200) }),
  z.object({ action: z.literal("graph-read"), workspace, version: z.number().int().nonnegative(), query: graphQuery }),
  z.object({ action: z.literal("mcp-diagnostic"), workspace, readOnly: z.boolean(), client: z.enum(localClients).optional() }),
  z.object({ action: z.literal("project-icons"), workspace }),
  z.object({ action: z.literal("rescan-project-icons"), workspace }),
  z.object({ action: z.literal("project-appearance"), workspace, iconMode: z.enum(appearanceModes),
    candidate: z.string().regex(/^[0-9a-f]{64}$/).optional(), preview: z.literal(true).optional(), displayName: z.string().trim().max(80), emoji: z.string().trim().max(32).optional(),
    image: z.string().max(Math.ceil(uploadIconLimit / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/).optional() }),
  z.object({ action: z.literal("local-agents"), workspace }),
  z.object({ action: z.literal("agent-preview"), ...localAgentChange }),
  z.object({ action: z.literal("agent-apply"), ...localAgentChange, fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.object({ action: z.literal("issue-mcp-credential"), workspace, name: credentialName, days: credentialDays, scope: credentialScope.default("read") }),
  z.object({ action: z.literal("revoke-mcp-credential"), workspace, id: idInput }),
  z.object({ action: z.literal("delete-repository"), workspace, confirmation: z.string().max(200) }),
  z.object({ action: z.literal("create-team"), name: teamName }),
  z.object({ action: z.literal("rename-team"), team, name: teamName }),
  z.object({ action: z.literal("invite"), team, role: z.enum(["admin", "member", "viewer"]), days: z.number().int().min(1).max(30).default(7) }),
  z.object({ action: z.literal("revoke-invitation"), team, id: idInput }),
  z.object({ action: z.literal("accept-invitation"), token: z.string().max(100) }),
  z.object({ action: z.literal("set-role"), team, user: idInput, role }),
  z.object({ action: z.literal("remove-member"), team, user: idInput }),
  z.object({ action: z.literal("delete-team"), team, confirmation: z.string().max(200) }),
  z.object({ action: z.literal("delete-account"), confirmation: z.string().max(200) }),
  z.object({ action: z.literal("record-verification"), workspace, fields: manualInput }),
  z.object({ action: z.literal("upload-results"), workspace, fields: reportInput }),
  z.object({ action: z.literal("merge"), workspace, keep: idInput, other: idInput }),
  z.object({ action: z.literal("archive"), workspace, id: idInput, restore: z.boolean().default(false) }),
  z.object({ action: z.literal("bulk-review"), workspace, fields: bulkInput }),
  z.object({ action: z.literal("close-enrichment"), workspace }),
  z.object({ action: z.literal("linear-connect"), team, key: linearKey }),
  z.object({ action: z.literal("linear-disconnect"), team }),
  z.object({ action: z.literal("linear-projects"), team, cursor: linearCursor }),
  z.object({ action: z.literal("linear-issues"), team, project: linearId, cursor: linearCursor }),
  z.object({ action: z.literal("linear-save"), team, issue: linearId }),
  z.object({ action: z.literal("linear-unshare"), team, issue: linearId }),
  z.object({ action: z.literal("linear-context"), workspace, issue: linearId }),
  z.object({ action: z.literal("linear-knowledge"), workspace, issue: linearId }),
  z.object({ action: z.literal("linear-link"), workspace, issue: linearId, entity: idInput, remove: z.boolean().default(false) }),
  z.object({ action: z.literal("linear-propose"), workspace, issue: linearId, name: z.string().trim().min(1).max(120), excerpt: z.string().trim().min(8).max(4_000) }),
  z.object({ action: z.literal("feedback"), team, workspace: workspace.optional(), target: idInput.optional(),
    kind: z.enum(["incorrect-knowledge", "retrieval", "confusing", "bug", "other"]), message: z.string().trim().min(8).max(2_000),
    view: z.string().max(32).optional() }),
  z.object({ action: z.literal("resolve-feedback"), team, id: idInput }),
  z.object({ action: z.literal("intelligence-status"), workspace: idInput.optional() }),
  z.object({ action: z.literal("intelligence-settings"), enabled: z.boolean().optional(), model: z.enum(semanticModelIds).optional(),
    device: z.enum(["auto", "cpu", "dml", "webgpu"]).optional(), threads: z.number().int().min(0).max(64).optional() }),
  z.object({ action: z.literal("intelligence-download"), model: z.enum(semanticModelIds), consent: z.literal(true) }),
  z.object({ action: z.literal("intelligence-remove"), model: z.enum(semanticModelIds) }),
  z.object({ action: z.literal("intelligence-calibrate") }),
  z.object({ action: z.literal("intelligence-retry"), workspace }),
]);
type Body = z.infer<typeof bodySchema>;

/** Minimum role per repository-scoped action. Viewers read; members curate knowledge; admins manage connections. */
const repositoryRole: Partial<Record<Body["action"], Role>> = {
  "knowledge-coverage": "viewer", "project-briefing": "viewer", "code-intelligence": "viewer", "code-intelligence-control": "admin", "code-intelligence-source": "viewer", "session-context": "viewer", "handoff-status": "member", "session-delete": "admin", "handoff-delete": "admin",
  sync: "member", "enable-live": "admin", "local-status": "viewer", "pause-local": "admin",
  "index-preferences": "admin", "intelligence-status": "viewer", "intelligence-retry": "admin",
  "knowledge-find": "viewer", "graph-read": "viewer", "change-impact": "viewer",
  create: "member", edit: "member", verify: "member", link: "member", review: "member",
  "schedule-proposal": "member", "edit-proposal": "member", "curate-proposal": "member", "lease-review": "member", "delegated-history": "viewer", "delegated-status": "viewer",
  "protect-concept": "admin", "undo-delegated": "admin", "proposal-evidence": "viewer", "accept-evidence-updates": "member", "review-capture": "member", evidence: "viewer", semantic: "member",
  "semantic-review": "member", task: "viewer", "mcp-diagnostic": "member", "issue-mcp-credential": "viewer",
  "project-icons": "viewer", "rescan-project-icons": "admin", "project-appearance": "admin", "local-agents": "admin", "agent-preview": "admin", "agent-apply": "admin",
  "local-source": "viewer", "reveal-project": "viewer",
  "revoke-mcp-credential": "viewer", "delete-repository": "admin", "record-verification": "member", "upload-results": "member",
  merge: "member", archive: "member", "bulk-review": "member", "close-enrichment": "member",
  "linear-context": "viewer", "linear-knowledge": "viewer", "linear-link": "member", "linear-propose": "member",
  feedback: "viewer",
};

const ok = (result: unknown) => json({ result: result ?? null });

export async function POST(request: Request) {
  const rejected = guardMutation(request);
  if (rejected) return rejected;
  try {
    const body = bodySchema.parse(await readJson(request));
    if (body.action === "login") {
      if (mode() !== "local") return failure("Sign in with GitHub.", 400);
      if (!allow(`login:${clientAddress(request)}`, 10)) return failure("Too many attempts. Wait a minute and try again.", 429);
      if (!keyMatches(body.key.trim())) return failure("The local access key does not match.", 401);
      const token = withStore(store => createSession(store, localOperatorId));
      return setCookie(json({ ok: true }), sessionCookie, token, sessionCookieOptions());
    }
    const token = sessionToken(request);
    const principal = withStore(store => sessionUser(store, token));
    if (!principal) return failure(mode() === "hosted" ? "Sign in to continue." : "Unlock the local workspace first.", 401);
    if (body.action === "logout") {
      withStore(store => endSession(store, token));
      const response = json({ ok: true });
      for (const name of [sessionCookie, identityCookie, flowCookie]) setCookie(response, name, null);
      return response;
    }
    if ("workspace" in body && body.workspace && repositoryRole[body.action]) {
      const repository = body.workspace;
      withStore(store => authorizeRepository(store, principal, repository, repositoryRole[body.action]!));
    }
    return await handle(body, principal, token);
  } catch (error) {
    return errorResponse(error, "workspace");
  }
}

async function handle(body: Body, principal: User, token: string | undefined) {
  if (body.action === "project-icons" || body.action === "rescan-project-icons") {
    return ok(await projectIconDetails(token, body.workspace, body.action === "rescan-project-icons"));
  }
  if (body.action === "project-appearance") {
    if (body.displayName && /[\p{Cc}\p{Bidi_Control}]/u.test(body.displayName)) throw new Error("Enter a display name without control characters.");
    if (body.iconMode === "emoji" && (!body.emoji || !/[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(body.emoji) ||
        [...new Intl.Segmenter().segment(body.emoji)].length !== 1)) throw new Error("Enter one emoji.");
    const bytes = body.iconMode === "image" && body.image ? Buffer.from(body.image, "base64") : null;
    if (bytes && bytes.length > uploadIconLimit) throw new Error("Choose an image under 64 KiB.");
    const image = bytes && await normalizeProjectIcon(bytes);
    if (body.preview) {
      if (!image) throw new Error("Choose a custom image.");
      return ok(image.toString("base64"));
    }
    return ok(withStore(store => store.transaction(() => {
      authorizeRepository(store, principal, body.workspace, "admin");
      const old = store.get("SELECT custom_image FROM project_appearance WHERE workspace_id=?", body.workspace);
      const candidate = body.iconMode === "image" && body.candidate
        ? cachedProjectIcons(store, body.workspace).find(item => item.id === body.candidate) : undefined;
      if (body.candidate && !candidate) throw new Error("This icon changed. Browse the current discoveries and choose it again.");
      if (body.iconMode === "image" && !candidate && !image && !old?.custom_image) throw new Error("Choose a custom image.");
      const newImage = candidate ? Buffer.from(candidate.png, "base64") : image;
      store.run(`INSERT INTO project_appearance(workspace_id,display_name,icon_mode,emoji,custom_image,selected_source,selected_reason,version)
        VALUES (?,?,?,?,?,?,?,1) ON CONFLICT(workspace_id) DO UPDATE SET display_name=excluded.display_name,
        icon_mode=excluded.icon_mode, emoji=excluded.emoji,
        custom_image=coalesce(excluded.custom_image,project_appearance.custom_image),
        selected_source=CASE WHEN excluded.custom_image IS NULL THEN project_appearance.selected_source ELSE excluded.selected_source END,
        selected_reason=CASE WHEN excluded.custom_image IS NULL THEN project_appearance.selected_reason ELSE excluded.selected_reason END, version=project_appearance.version+1`,
        body.workspace, body.displayName || null, body.iconMode, body.iconMode === "emoji" ? body.emoji ?? null : null, newImage, candidate?.path ?? null, candidate?.reason ?? null);
    })));
  }
  if (body.action === "queue-index" || body.action === "index-status" || body.action === "index-control") {
    if (mode() !== "local" || principal.id !== localOperatorId) throw new AccessError("Local indexing jobs are only available to the local operator.");
    return ok(withStore(store => store.transaction(() => {
      if (body.action === "queue-index") return enqueueIndex(store, principal, body);
      const job = indexJob(store, body.job);
      authorizeTeam(store, principal, job.team, body.action === "index-control" ? "admin" : "viewer");
      return body.action === "index-status" ? job : controlIndex(store, job, body.operation, body.settings);
    }, body.action !== "index-status")));
  }
  if (body.action === "index-preferences" || body.action === "sync") {
    const result = withStore(store => store.transaction(() => {
      const { team } = authorizeRepository(store, principal, body.workspace, body.action === "sync" ? "member" : "admin");
      if (body.action === "index-preferences" && connection(store, body.workspace)) {
        const result = configureGitHubIndex(store, body.workspace, body.settings);
        audit(store, team, principal.login, "github.index-preferences", body.workspace, body.settings);
        return result;
      }
      if (mode() !== "local" || principal.id !== localOperatorId) throw new AccessError("Local sync is only available to the operator.");
      if (body.action === "index-preferences") return enqueueRefresh(store, body.workspace, body.settings);
      if (projectIndexSettings(store, body.workspace)) return enqueueRefresh(store, body.workspace);
    }));
    if (result) return ok(result);
  }
  if (body.action === "import" || body.action === "import-selection" || body.action === "preview-selection" ||
    body.action === "pick-local" || body.action === "enable-live" || body.action === "sync") {
    if (mode() !== "local" || principal.id !== localOperatorId) {
      throw new AccessError("Local project operations are available to the operator on a local installation.");
    }
    if ("team" in body) withStore(store => authorizeTeam(store, principal, body.team, "admin"));
    if (body.action === "pick-local") {
      const { pickLocalPaths } = await import("../../../core/local-dialog.ts");
      const paths = await pickLocalPaths(body.kind);
      withStore(store => {
        const current = sessionUser(store, token);
        if (!current) throw new AccessError("Unlock the local workspace first.", 401);
        authorizeTeam(store, current, body.team, "admin");
      });
      return ok(paths);
    }
    if ("workspace" in body) return ok(await runLocalIndex(body, databasePath(), token));
    const paths = "path" in body ? [body.path.trim()] : body.paths;
    if (body.action === "preview-selection") return ok(await runLocalIndex({ action: "preview", paths, team: body.team,
      source: body.source, ref: body.ref, settings: body.settings }, databasePath(), token));
    return ok(await runLocalIndex({ action: "import", paths, team: body.team, source: body.source,
      ...("name" in body ? { name: body.name } : {}),
    }, databasePath(), token));
  }
  if (body.action === "feedback" && !allow(`feedback:${principal.id}`, 8)) return failure("Too many reports. Try again in a minute.", 429);
  if (body.action === "linear-connect" || body.action === "linear-projects" || body.action === "linear-issues" || body.action === "linear-save") {
    const auth = (store: Store) => authorizeTeam(store, principal, body.team, "admin");
    const credential = withStore(store => {
      auth(store);
      return body.action === "linear-connect" ? null : linearCredential(store, body.team);
    });
    if (!allow(`linear:${principal.id}`, 60)) return failure("Too many Linear requests. Try again in a minute.", 429);
    try {
      if (body.action === "linear-connect") {
        const organization = await new Linear(body.key).organization();
        withStore(store => store.transaction(() => {
          auth(store);
          connectLinear(store, body.team, body.key, organization, principal.login);
          audit(store, body.team, principal.login, "linear.connected", organization.id);
        }));
        return ok(organization);
      }
      const client = new Linear(credential!.token);
      if (body.action === "linear-projects" || body.action === "linear-issues") {
        const result = body.action === "linear-projects" ? await client.projects(body.cursor) : await client.issues(body.project, body.cursor);
        withStore(auth);
        return ok(result);
      }
      const issue = await client.issue(body.issue);
      withStore(store => store.transaction(() => {
        auth(store);
        saveIssue(store, body.team, credential!.sealed, issue);
      }));
      return ok(issue.id);
    } catch (error) {
      if (error instanceof TypeError || (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name))) {
        return failure("Could not reach Linear. Check the connection and try again.", 502);
      }
      throw error;
    }
  }
  if (body.action === "evidence") {
    const store = new Store();
    try {
      const { workspace: id, id: entity, index, proposal, version } = body;
      if (connection(store, id)) {
        if (!allow(`github-evidence:${principal.id}`, 30)) return failure("Too many evidence reads. Try again in a minute.", 429);
        const evidence = await githubEvidence(new GitHub(githubConfig()), store, id, entity, index, proposal, version);
        authorizeRepository(store, principal, id, "viewer");
        return ok(evidence);
      }
      const repository = store.workspace(id);
      if (mode() === "hosted" && !repository.demo) return failure("Connect GitHub to read source excerpts on hosted Sembrel.", 400);
      const local = mode() === "local" && principal.id === localOperatorId &&
        (repository.sourceMode === "live" || repository.sourceMode === "committed");
      return ok({ ...readEvidence(store, id, entity, index, proposal, version), ...(local ? { local: { editors: installedEditors() } } : {}) });
    } finally { store.close(); }
  }
  if (body.action === "local-source" || body.action === "reveal-project") {
    if (mode() !== "local" || principal.id !== localOperatorId) throw new AccessError("Native source actions are only available to the local operator.");
    if (body.action === "reveal-project") {
      const location = withStore(store => {
        authorizeRepository(store, principal, body.workspace, "viewer");
        const project = projectSelection(store, body.workspace);
        if (project.files?.length) return { path: currentLocalFile(project, project.files[0]).absolute, file: true };
        if (localSelection([project.root]).root !== project.root) throw new Error("The original project folder is unavailable.");
        return { path: project.root, file: false };
      });
      await revealLocal(location.path, location.file);
      return ok(true);
    }
    const detail = withStore(store => {
      authorizeRepository(store, principal, body.workspace, "viewer");
      return compareLocalEvidence(store, body.workspace, body.id, body.index, body.proposal, body.version);
    });
    if (body.operation === "compare") return ok(detail);
    if (body.operation === "reveal") await revealLocal(detail.absolute, true);
    else await openLocalEditor(detail.absolute, detail.source.line, body.operation);
    return ok(true);
  }
  if (body.action === "semantic") {
    const store = new Store();
    try { return ok(await analyzePublicObservation(store, body.workspace, body.id)); } finally { store.close(); }
  }
  if (body.action === "mcp-diagnostic") {
    if (mode() !== "local" || principal.id !== localOperatorId) throw new AccessError("Local stdio diagnostics are not available here.");
    const client = body.client;
    const project = client ? withStore(store => {
      authorizeRepository(store, principal, body.workspace, "admin");
      return agentLaunch(store, body.workspace, client, resolve("bin/sembrel.js"), databasePath());
    }) : undefined;
    const { diagnoseMcp } = await import("../../../core/mcp-diagnostics.ts");
    return ok(await diagnoseMcp(body.workspace, body.readOnly, project));
  }
  if (body.action === "delete-account") {
    withStore(store => deleteAccount(store, principal, body.confirmation, purgeWorkspace));
    const response = json({ result: true });
    for (const name of [sessionCookie, identityCookie, flowCookie]) setCookie(response, name, null);
    return response;
  }
  if (body.action.startsWith("intelligence-")) {
    // Models and vectors live on this machine. Reading status follows repository roles; changing models, downloading
    // (an explicit consent flag is required) or calibrating is reserved to the local operator.
    if (mode() !== "local") throw new AccessError("Local semantic intelligence is available on local installations.");
    const embeddings = await import("../../../core/embeddings.ts");
    const store = new Store(databasePath());
    try {
      if (body.action === "intelligence-status") return ok(await embeddings.intelligenceStatus(store, body.workspace));
      if (principal.id !== localOperatorId) throw new AccessError("Only the local operator can change semantic intelligence.");
      if (body.action === "intelligence-settings") {
        const { action: _action, ...changes } = body;
        void _action;
        if (changes.enabled && !embeddings.modelInstalled(changes.model ?? embeddings.semanticSettings(store).model)) {
          throw new Error("Download the selected model before turning semantic intelligence on.");
        }
        embeddings.saveSemanticSettings(store, changes);
      } else if (body.action === "intelligence-download") await embeddings.downloadModel(store, body.model);
      else if (body.action === "intelligence-remove") embeddings.removeModel(store, body.model);
      else if (body.action === "intelligence-calibrate") await embeddings.calibrate(store);
      else if (body.action === "intelligence-retry") {
        authorizeRepository(store, principal, body.workspace, "admin");
        embeddings.retrySemantic(store, body.workspace);
      }
      return ok(await embeddings.intelligenceStatus(store));
    } finally { store.close(); }
  }
  // Semantic retrieval embeds the task locally before the synchronous transaction; it is skipped when unavailable.
  let semantic: SemanticQuery | null = null;
  if (body.action === "task") {
    const store = new Store(databasePath());
    try {
      authorizeRepository(store, principal, body.workspace, "viewer");
      semantic = await semanticQuery(store, body.workspace, body.task);
    } finally { store.close(); }
  }
  return ok(withStore(store => {
    const actor = principal.login;
    switch (body.action) {
      case "knowledge-coverage": return body.focus ? workspaceInvestigationRequest(store, body.workspace, body.focus)
        : workspaceKnowledgeCoverage(store, body.workspace);
      case "project-briefing": return briefingWithIntelligence(store, body.workspace, { budget: body.budget });
      case "code-intelligence-source": {
        if (body.query.operation !== "ranges" || body.query.ranges.some(range => !range.blob)) throw new Error("An indexed source range and blob are required.");
        return store.transaction(() => {
          authorizeRepository(store, principal, body.workspace, "viewer");
          return inspectSource(store, body.workspace, body.query);
        }, false);
      }
      case "code-intelligence-control": return store.transaction(() => {
        authorizeRepository(store, principal, body.workspace, "admin");
        return controlIntelligence(store, body.workspace, body.operation);
      });
      case "code-intelligence": return store.transaction(() => {
        authorizeRepository(store, principal, body.workspace, "viewer");
        return inspectIntelligence(store, body.workspace, body.query);
      }, false);
      case "session-context": return sessionContext(store, body.workspace, body.query);
      case "handoff-status": return updateHandoff(store, { workspaceId: body.workspace, handoffId: body.id, actorId: actor,
        status: body.status, expectedVersion: body.version });
      case "handoff-delete": return deleteHandoff(store, { workspaceId: body.workspace, handoffId: body.id, actorId: actor });
      case "session-delete": return deleteSession(store, { workspaceId: body.workspace, sessionId: body.id, actorId: actor });
      case "demo": {
        authorizeTeam(store, principal, body.team, "member");
        return seedDemo(store, body.team);
      }
      case "local-status":
      case "pause-local": return store.transaction(() => {
        if (mode() !== "local" || principal.id !== localOperatorId) throw new AccessError("Local indexing is not available here.");
        authorizeRepository(store, principal, body.workspace, body.action === "local-status" ? "viewer" : "admin");
        return body.action === "local-status" ? localStatus(store, body.workspace) : pauseLocal(store, body.workspace, body.paused);
      });
      case "local-agents":
      case "agent-preview":
      case "agent-apply": {
        if (mode() !== "local" || principal.id !== localOperatorId) throw new AccessError("Local agent configuration is not available here.");
        const script = resolve("bin/sembrel.js"), database = databasePath();
        return store.transaction(() => {
          authorizeRepository(store, principal, body.workspace, "admin");
          if (body.action === "local-agents") return agentInventory(store, body.workspace, script, database);
          const grant = body.fullAccess ? { ...body.fullAccess, grantedBy: principal.id } : undefined;
          if (body.action === "agent-preview") return previewAgent(store, body.workspace, body.client, body.operation, body.readOnly, script, database, grant);
          applyAgent(store, body.workspace, body.client, body.operation, body.readOnly, script, database, body.fingerprint, grant);
          audit(store, store.workspace(body.workspace).team, actor, `agent.${body.operation}`, body.workspace,
            { client: body.client, fullAccess: body.fullAccess ?? null });
          return agentInventory(store, body.workspace, script, database);
        }, body.action === "agent-apply");
      }
      case "create": return addEntity(store, body.workspace, body.fields);
      case "edit": return editEntity(store, body.workspace, body.id, body.fields);
      case "verify": {
        const result = verifyEntity(store, body.workspace, body.id, body.version);
        audit(store, store.workspace(body.workspace).team, actor, "entity.verified", body.id, { revision: result.version });
        return result;
      }
      case "link": return setLink(store, body.workspace, body.id, body.target, body.label, body.remove);
      case "review": return review(store, body.workspace, body.id, body.status, body.editVersion);
      case "schedule-proposal": return scheduleProposal(store, body.workspace, body.id, body.defer);
      case "record-verification": return recordVerification(store, body.workspace, "person", actor, body.fields);
      case "upload-results": return ingestReport(store, body.workspace, "person", `${actor} (uploaded report)`, body.fields);
      case "merge": {
        const result = mergeEntities(store, body.workspace, body.keep, body.other, actor);
        audit(store, store.workspace(body.workspace).team, actor, "entity.merged", body.other, { into: body.keep });
        return result;
      }
      case "archive": return archiveEntity(store, body.workspace, body.id, actor, body.restore);
      case "bulk-review": return bulkReview(store, body.workspace, actor, body.fields);
      case "close-enrichment": return closeEnrichment(store, body.workspace);
      case "linear-disconnect": return store.transaction(() => {
        authorizeTeam(store, principal, body.team, "admin");
        disconnectLinear(store, body.team);
        audit(store, body.team, actor, "linear.disconnected");
        return true;
      });
      case "linear-context": return issueContext(store, body.workspace, body.issue);
      case "linear-unshare": return store.transaction(() => {
        authorizeTeam(store, principal, body.team, "admin");
        return unshareIssue(store, body.team, body.issue);
      });
      case "linear-knowledge": return issueKnowledge(store, body.workspace, body.issue);
      case "linear-link": return linkIssue(store, body.workspace, body.issue, body.entity, actor, body.remove);
      case "linear-propose": return proposeIssueRequirement(store, body.workspace, body.issue, body.name, body.excerpt, actor);
      case "feedback": {
        authorizeTeam(store, principal, body.team, "viewer");
        if (body.workspace) {
          authorizeRepository(store, principal, body.workspace, "viewer");
          if (store.workspace(body.workspace).team !== body.team) throw new AccessError("Repository not found.", 404);
          if (body.target) store.entity(body.workspace, body.target);
        }
        const id = randomUUID();
        store.run("INSERT INTO feedback VALUES (?,?,?,?,?,?,?,?,?, 'open', ?)", id, body.team, body.workspace ?? null, principal.id,
          body.kind, body.target ?? null, body.message, body.view ?? null, "web", Date.now());
        return id;
      }
      case "resolve-feedback": {
        authorizeTeam(store, principal, body.team, "admin");
        return store.run("UPDATE feedback SET status='resolved' WHERE id=? AND team_id=?", body.id, body.team).changes;
      }
      case "proposal-evidence": return readProposalEvidence(store, body.workspace, body.kind, body.id, body.index, body.reviewed);
      case "delegated-history": return knowledgeHistory(store, body.workspace, { ...body, limit: body.id ? 1 : 12 });
      case "delegated-status": return { runs: enrichmentRuns(store, body.workspace, 4), pending: pendingReviewCounts(store, body.workspace),
        recentVerification: Number(store.get("SELECT count(*) AS count FROM verification_records WHERE workspace_id=? AND recorded_at>?",
          body.workspace, Date.now() - 7 * 86_400_000)?.count ?? 0) };
      case "lease-review": return leaseProposalEdit(store, body.workspace, principal.id, body.kind, body.id, body.lease, body.release);
      case "protect-concept":
      case "undo-delegated": return store.transaction(() => {
        const { team } = authorizeRepository(store, principal, body.workspace, "admin");
        const result = body.action === "protect-concept" ? protectKnowledge(store, body.workspace, body.id, actor, body.enabled)
          : undoKnowledge(store, body.workspace, body.id, body.ordinal, actor, body.reason);
        audit(store, team, actor, body.action, body.id, body.action === "protect-concept" ? { protected: body.enabled } : { ordinal: body.ordinal });
        return result;
      });
      case "curate-proposal": return store.transaction(() => {
        authorizeRepository(store, principal, body.workspace, "member");
        const result = curateProposal(store, body.workspace, actor, body.fields);
        if (result.outcome) audit(store, store.workspace(body.workspace).team, actor, `proposal.${result.outcome}`, body.fields.id,
          { kind: body.fields.kind, result: result.resultId, changed: Object.keys(result.original).filter(key => result.original[key] !== result.reviewed[key]) });
        return result;
      });
      case "accept-evidence-updates": return acceptEvidenceUpdates(store, body.workspace, body.items);
      case "edit-proposal": return editProposal(store, body.workspace, body.id, body.editVersion, body.patch);
      case "review-capture": {
        const result = reviewCapture(store, body.workspace, actor, body.id, body.accept);
        audit(store, store.workspace(body.workspace).team, actor, body.accept ? "proposal.accepted" : "proposal.dismissed", body.id,
          { from: captureProposal(store, body.workspace, body.id).actor });
        return result;
      }
      case "semantic-review": return reviewInterpretation(store, body.workspace, body.id, body.claim, body.status);
      case "change-impact": return store.transaction(() => {
        authorizeRepository(store, principal, body.workspace, "viewer");
        return changeImpact(store, body.workspace, body.value, body.type);
      }, false);
      case "task": return store.transaction(() => {
        authorizeRepository(store, principal, body.workspace, "viewer");
        if (body.sibling) authorizeRepository(store, principal, body.sibling, "viewer");
        return workspaceTaskContext(store, body.workspace, body.task, { budget: body.budget, explain: body.explain, semantic }, body.sibling);
      }, false);
      case "knowledge-find": return store.conceptsPage(body.workspace, body.query, 0, 10);
      case "graph-read": return store.transaction(() => {
        authorizeRepository(store, principal, body.workspace, "viewer");
        const graph = store.graphMap(body.workspace, body.version);
        if (!graph) return { stale: true };
        const query = body.query;
        switch (query.kind) {
          case "tiles": return { data: graph.tiles(query.tiles) };
          case "area": return { data: graph.area(query.id, query.page, query.filter) };
          case "bundles": return { data: graph.bundles(query.filters) };
          case "concept": return { data: graph.concept(query.id, query.filters) };
          case "focus": return { data: graph.focus(query.id, query.hops, query.direction, query.expanded, query.filters) };
          case "path": return { data: graph.path(query.from, query.to, query.filters) };
          case "relationship": return { data: graph.relationship(query.edge) };
        }
      }, false);
      case "issue-mcp-credential": {
        if (!remoteMcpUrl()) throw new Error("Remote MCP is disabled on this Sembrel installation.");
        const { role } = authorizeRepository(store, principal, body.workspace, body.scope === "propose" ? "member" : "viewer");
        const result = issueCredential(store, body.workspace, body.name, body.days, body.scope, principal.id);
        audit(store, store.workspace(body.workspace).team, actor, "credential.issued", result.credential.id, { scope: body.scope, role });
        return result;
      }
      case "revoke-mcp-credential": {
        if (credentialOwner(store, body.workspace, body.id) !== principal.id) authorizeRepository(store, principal, body.workspace, "admin");
        revokeCredential(store, body.workspace, body.id);
        audit(store, store.workspace(body.workspace).team, actor, "credential.revoked", body.id);
        return true;
      }
      case "delete-repository": {
        const target = store.workspace(body.workspace);
        if (body.confirmation !== target.name) throw new Error("Enter the repository name exactly to confirm deletion.");
        store.transaction(() => purgeWorkspace(store, body.workspace));
        audit(store, target.team, actor, "repository.deleted", body.workspace, { name: target.name });
        return true;
      }
      case "create-team": return createTeam(store, principal, body.name);
      case "rename-team": return renameTeam(store, principal, body.team, body.name);
      case "invite": {
        if (mode() !== "hosted") throw new AccessError("Invitations require a hosted installation with GitHub sign-in.");
        return invite(store, principal, body.team, body.role, body.days);
      }
      case "revoke-invitation": return revokeInvitation(store, principal, body.team, body.id);
      case "accept-invitation": return acceptInvitation(store, principal, body.token);
      case "set-role": return setRole(store, principal, body.team, body.user, body.role);
      case "remove-member": return removeMember(store, principal, body.team, body.user);
      case "delete-team": return deleteTeam(store, principal, body.team, body.confirmation, purgeWorkspace);
    }
    return null;
  }));
}
