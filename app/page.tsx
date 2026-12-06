import { delegatedRevision } from "../core/knowledge-operations.ts";
import { curationItems } from "../core/curation.ts";
import { pendingReviewCounts } from "../core/review-records.ts";
import { setting } from "../core/env.ts";
import { cookies, headers } from "next/headers";
import { Suspense } from "react";
import { Startup } from "./startup.tsx";
import { notFound } from "next/navigation";
import { resolve } from "node:path";
import { AccessError, atLeast, auditLog, authorizeTeam, invitations, localOperatorId, members, sessionUser, teamsFor } from "../core/accounts.ts";
import { sessionCookie } from "../core/auth.ts";
import { indexLimits } from "../core/git.ts";
import { captureProposals, workRecords } from "../core/capture.ts";
import { hostAllowed, mode } from "../core/config.ts";
import { requirementCoverage } from "../core/coverage.ts";
import { githubAvailable } from "../core/github/client.ts";
import { githubIdentity, identityCookie } from "../core/github/oauth.ts";
import { defaultIndexSettings, indexActivity, indexHardware, indexJob, projectIndexSettings } from "../core/index-jobs.ts";
import { connection, jobHistory } from "../core/github/repositories.ts";
import { enrichmentRuns } from "../core/enrichment.ts";
import { archived, completeness } from "../core/lifecycle.ts";
import { linearConnection, linearIssues } from "../core/linear.ts";
import { localStatus } from "../core/local-watch.ts";
import { milestones } from "../core/milestones.ts";
import { credentials, remoteMcpUrl } from "../core/mcp-access.ts";
import { semanticClaims, semanticStatus } from "../core/semantic.ts";
import { databasePath, withStore } from "../core/store.ts";
import { usageSummary } from "../core/usage.ts";
import { Site } from "./site.tsx";
import { Indexing } from "./indexing.tsx";
import { WorkspaceApp } from "./workspace.tsx";
import type { AppProps } from "./workspace.tsx";

type Params = Record<"w" | "t" | "v" | "id" | "index" | "q" | "p" | "github" | "invite" | "signin", string | string[] | undefined>;
const one = (value: string | string[] | undefined) => typeof value === "string" ? value : undefined;

/**
 * The host check runs before anything streams, so a refused host still receives a real 404. The workspace render
 * then streams behind the startup screen: the first visit shows Sembrel at once instead of a blank page while
 * the database is read. Client navigations are transitions, which keep the current screen in place instead.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const requestHeaders = await headers();
  if (!hostAllowed(requestHeaders.get("host"))) notFound();
  return <Suspense fallback={<Startup />}><Workspace searchParams={searchParams} /></Suspense>;
}

async function Workspace({ searchParams }: { searchParams: Promise<Params> }) {
  const [params, jar] = await Promise.all([searchParams, cookies()]);
  // Database reads below are synchronous. Yield once so the startup screen can flush before they begin.
  await new Promise(resolve => setImmediate(resolve));
  const hosted = mode() === "hosted";
  const token = jar.get(sessionCookie)?.value;
  const activeIndex = one(params.index);
  if (activeIndex && !hosted && activeIndex.length <= 100) {
    const job = withStore(store => {
      const principal = sessionUser(store, token);
      if (principal?.id !== localOperatorId) return null;
      try {
        const job = indexJob(store, activeIndex);
        authorizeTeam(store, principal, job.team, "viewer");
        return job;
      } catch (error) { if (error instanceof AccessError) notFound(); throw error; }
    });
    if (job) return <Indexing key={job.id} initial={job} />;
  }
  const id = one(params.id);
  const view = one(params.v) ?? "overview";
  const invite = one(params.invite);
  const loaded = withStore(store => store.transaction(() => {
    const principal = sessionUser(store, token);
    if (!principal) return null;
    const teams = teamsFor(store, principal.id);
    const requested = one(params.w);
    const repositoryTeam = requested ? store.get("SELECT team_id FROM workspaces WHERE id=?", requested)?.team_id : undefined;
    const team = teams.find(item => item.id === (repositoryTeam ?? one(params.t))) ?? teams[0] ?? null;
    const repositories = team ? store.teamWorkspaces(team.id) : [];
    // A repository outside the person's workspaces is indistinguishable from a missing one.
    const workspace = requested ? repositories.find(item => item.id === requested) : repositories[0];
    const missing = Boolean(requested && !workspace);
    const large = workspace && view === "overview" && !id && store.get(
      "SELECT 1 FROM entities WHERE workspace_id=? AND archived_at IS NULL LIMIT 1 OFFSET 4999", workspace.id);
    const pageNumber = Number(one(params.p));
    const largeAtlas = large ? store.largeAtlas(workspace.id, one(params.q)?.slice(0, 200) ?? "",
      Number.isInteger(pageNumber) && pageNumber > 0 ? Math.min(pageNumber, 20_000) : 0) : null;
    const captures = workspace && view === "changes" ? captureProposals(store, workspace.id) : [];
    const claimQueue = workspace && view === "changes" ? semanticClaims(store, workspace.id) : [];
    const reviewProposals = workspace && view === "changes" ? store.proposals(workspace.id, 200) : [];
    const hasReviewCandidates = workspace && view === "changes" && store.get(`SELECT 1 FROM entities
      WHERE workspace_id=? AND archived_at IS NULL AND (extractor_key IS NULL OR kind IN ('decision','requirement')) LIMIT 1`, workspace.id);
    const repositoryReview = workspace && view === "changes" && !captures.length && !claimQueue.length &&
      reviewProposals.every(item => item.origin === "repository");
    const metadataView = ["understanding", "project-context", "impact", "coverage", "graph", "integrations", "github", "linear", "members", "settings", "account"].includes(view);
    const data = !workspace ? null : largeAtlas || metadataView ? { workspace, entities: [], relationships: [], proposals: [], revisions: [],
      syncs: view === "changes" ? store.syncRuns(workspace.id) : [] }
      : repositoryReview ? store.repositoryReviewData(workspace, reviewProposals, Boolean(hasReviewCandidates)) : store.data(workspace.id, id);
    const graph = workspace && view === "graph" ? {
      version: Number(store.get("SELECT graph_version FROM workspaces WHERE id=?", workspace.id)?.graph_version),
      counts: store.all("SELECT kind, count(*) AS total FROM entities WHERE workspace_id=? AND archived_at IS NULL GROUP BY kind", workspace.id)
        .map(row => ({ kind: String(row.kind), total: Number(row.total) })),
    } : null;
    const remote = workspace ? connection(store, workspace.id) ?? null : null;
    const entity = data && id && data.entities.some(item => item.id === id) ? id : undefined;
    const canAdmin = team ? atLeast(team.role, "admin") : false;
    const coverage = workspace && !largeAtlas && (view === "overview" || entity)
      ? requirementCoverage(store, workspace.id) : null;
    const initialTask = workspace && view === "impact" && id ? store.conceptReferences(workspace.id, [id])[0]?.name : undefined;
    const current = data?.entities.find(item => item.id === entity);
    return {
      principal, teams, team, largeAtlas, repositories: hosted ? repositories.map(repo => ({ ...repo, repo: null })) : repositories,
      data: hosted && data ? { ...data, workspace: { ...data.workspace, repo: null } } : data, missing, remote,
      localStatus: !hosted && workspace?.sourceMode === "live" ? localStatus(store, workspace.id) : null,
      indexing: !hosted && team && principal.id === localOperatorId ? indexActivity(store, team.id) : [],
      indexPreferences: workspace && view === "settings" ? projectIndexSettings(store, workspace.id) : undefined,
      jobs: remote && ["github", "changes", "overview"].includes(view) ? jobHistory(store, remote.workspace) : [],
      interpretations: entity ? semanticClaims(store, data!.workspace.id, entity) : [],
      work: workspace && entity ? workRecords(store, workspace.id, entity, 8) : [],
      analysis: workspace && (entity || view === "settings") ? semanticStatus(store, workspace.id) : null,
      agentCredentials: workspace && view === "integrations" ? credentials(store, workspace.id) : [],
      delegatedConcept: current && workspace ? delegatedRevision(store, workspace.id, current.id, current.version) : null,
      knowledgeProtected: Boolean(entity && workspace &&
        store.get("SELECT 1 FROM knowledge_protection WHERE workspace_id=? AND entity_id=?", workspace.id, entity)),
      captures, claimQueue, pendingCounts: workspace ? pendingReviewCounts(store, workspace.id) : null, repositoryReview: Boolean(repositoryReview),
      curation: data && view === "changes" && !repositoryReview ? curationItems(store, data.workspace.id, captures, data.proposals, claimQueue, data.entities) : [],
      coverage, initialTask, graph,
      checklist: current && data && coverage ? completeness(current, data.entities, data.relationships, coverage.requirements) : null,
      maintenance: data && view === "changes" ? (() => {
        const archive = archived(store, data.workspace.id);
        return {
          runs: enrichmentRuns(store, data.workspace.id), analyze: Boolean(hasReviewCandidates), archived: archive,
          mergeTargets: store.conceptReferences(data.workspace.id, archive.flatMap(item => item.mergedInto ? [item.mergedInto] : [])),
        };
      })() : null,
      milestones: workspace && (view === "integrations" || view === "overview") ? milestones(store, workspace.id) : {},
      linear: team && view === "linear" ? { connection: linearConnection(store, team.id) ?? null, issues: linearIssues(store, team.id) } : null,
      feedback: canAdmin && team && view === "settings" ? store.all(
        "SELECT id, kind, message, context, status FROM feedback WHERE team_id=? ORDER BY created_at DESC LIMIT 50", team.id
      ).map(row => ({ id: String(row.id), kind: String(row.kind), message: String(row.message), context: String(row.context ?? ""), status: String(row.status) })) : [],
      team_details: team && view === "members" ? { members: members(store, team.id), invitations: canAdmin ? invitations(store, team.id) : [],
        audit: canAdmin ? auditLog(store, team.id, 40) : [] } : null,
      usage: team && ["settings", "members"].includes(view) ? usageSummary(store, team.id) : null,
      asOf: Number(store.get("SELECT unixepoch('subsec')*1000 AS now")?.now ?? 0),
    };
  }, false));
  if (!loaded && hosted) {
    const available = githubAvailable();
    const signIn = one(params.signin);
    return <Site signIn={available ? "/api/github/signin" : null}
      message={!available ? "GitHub sign-in is not configured on this installation." : signIn ? "GitHub sign-in did not complete. Try again." : undefined}
      primary={available ? { href: invite ? `/api/github/signin?next=${encodeURIComponent(`/?invite=${invite}`)}` : "/api/github/signin",
        label: invite ? "Sign in to accept invitation" : "Sign in with GitHub" } : { href: "/docs#self-hosting", label: "Read the setup guide" }} />;
  }
  const configured = Boolean(loaded) && githubAvailable();
  const slug = setting("GITHUB_APP_SLUG") ?? "";
  const props: AppProps = {
    indexLimits: indexLimits(),
    indexDefaults: defaultIndexSettings(), indexing: loaded?.indexing ?? [],
    indexHardware: hosted ? null : indexHardware(), indexPreferences: loaded?.indexPreferences ?? null,
    largeAtlas: loaded?.largeAtlas ?? null,
    initialTask: loaded?.initialTask,
    graph: loaded?.graph ?? null,
    repositoryReview: loaded?.repositoryReview ?? false,
    nativePicker: Boolean(loaded) && !hosted && process.platform === "win32",
    localStatus: loaded?.localStatus ?? null,
    mode: mode(), signedIn: Boolean(loaded), user: loaded?.principal ?? null, teams: loaded?.teams ?? [], team: loaded?.team ?? null,
    repositories: loaded?.repositories ?? [], data: loaded?.data ?? null, missing: loaded?.missing ?? false, view, entityId: id, invite,
    config: loaded && !hosted ? { script: resolve("bin/sembrel.js"), database: databasePath() } : { script: "", database: "" },
    github: { configured, installUrl: configured && /^[a-z0-9-]{1,100}$/.test(slug) ? `https://github.com/apps/${slug}/installations/new` : null,
      login: loaded && view === "github" ? githubIdentity(jar.get(identityCookie)?.value, token)?.login ?? null : null,
      callback: one(params.github) ?? null, connection: loaded?.remote ?? null, jobs: loaded?.jobs ?? [] },
    interpretations: loaded?.interpretations ?? [], work: loaded?.work ?? [], analysis: loaded?.analysis ?? null,
    asOf: loaded?.asOf ?? 0, remoteMcp: loaded && view === "integrations" ? remoteMcpUrl() : null,
    agentCredentials: loaded?.agentCredentials ?? [], captures: loaded?.captures ?? [], claimQueue: loaded?.claimQueue ?? [],
    curation: loaded?.curation ?? [], knowledgeProtected: loaded?.knowledgeProtected ?? false, delegatedConcept: loaded?.delegatedConcept ?? null, pendingCounts: loaded?.pendingCounts ?? null, coverage: loaded?.coverage ?? null,
    teamDetails: loaded?.team_details ?? null, usage: loaded?.usage ?? null, signInError: one(params.signin) ?? null,
    checklist: loaded?.checklist ?? null, maintenance: loaded?.maintenance ?? null, milestones: loaded?.milestones ?? {},
    linear: loaded?.linear ?? null, feedback: loaded?.feedback ?? [],
  };
  return <WorkspaceApp {...props} />;
}
