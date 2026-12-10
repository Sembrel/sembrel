/** Marks a migration that rebuilds tables; it runs with foreign-key enforcement suspended, then verified. */
export const rebuild = "-- rebuild";

export const migrations = [`
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, repo TEXT UNIQUE, commit_id TEXT, demo INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT
) STRICT;
CREATE UNIQUE INDEX one_demo ON workspaces(demo) WHERE demo = 1;
CREATE TABLE entities (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id), id TEXT NOT NULL, extractor_key TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('feature','system','requirement','decision')), name TEXT NOT NULL,
  description TEXT NOT NULL, expected TEXT NOT NULL, observed TEXT NOT NULL, sources TEXT NOT NULL,
  verification TEXT NOT NULL CHECK(verification IN ('inferred','unverified','verified')), parent_id TEXT,
  version INTEGER NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id, id), UNIQUE(workspace_id, extractor_key),
  FOREIGN KEY(workspace_id, parent_id) REFERENCES entities(workspace_id, id)
) STRICT;
CREATE TABLE relationships (
  workspace_id TEXT NOT NULL, source_id TEXT NOT NULL, target_id TEXT NOT NULL, label TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(origin IN ('observed','manual')),
  PRIMARY KEY(workspace_id, source_id, target_id, label, origin),
  FOREIGN KEY(workspace_id, source_id) REFERENCES entities(workspace_id, id),
  FOREIGN KEY(workspace_id, target_id) REFERENCES entities(workspace_id, id)
) STRICT;
CREATE TABLE file_index (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id), path TEXT NOT NULL, blob TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(workspace_id, path)
) STRICT;
CREATE TABLE revisions (
  workspace_id TEXT NOT NULL, entity_id TEXT NOT NULL, version INTEGER NOT NULL,
  reason TEXT NOT NULL, created_at TEXT NOT NULL, snapshot TEXT NOT NULL,
  PRIMARY KEY(workspace_id, entity_id, version),
  FOREIGN KEY(workspace_id, entity_id) REFERENCES entities(workspace_id, id)
) STRICT;
CREATE TABLE proposals (
  workspace_id TEXT NOT NULL, id TEXT NOT NULL, entity_id TEXT NOT NULL, origin TEXT NOT NULL,
  status TEXT NOT NULL, summary TEXT NOT NULL, patch TEXT NOT NULL, base_version INTEGER NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id, id),
  FOREIGN KEY(workspace_id, entity_id) REFERENCES entities(workspace_id, id)
) STRICT;
CREATE INDEX proposal_queue ON proposals(workspace_id, status, entity_id);
CREATE TABLE sync_runs (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id), commit_id TEXT NOT NULL, changed INTEGER NOT NULL,
  indexed INTEGER NOT NULL, created_at TEXT NOT NULL, id INTEGER PRIMARY KEY
) STRICT;
`, `
CREATE TABLE github_repositories (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  installation_id INTEGER NOT NULL, repository_id INTEGER NOT NULL,
  full_name TEXT NOT NULL, branch TEXT NOT NULL, private INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','paused','revoked')),
  connected_by TEXT NOT NULL,
  UNIQUE(repository_id, branch)
) STRICT;
CREATE INDEX github_installation ON github_repositories(installation_id, repository_id);
CREATE TABLE github_deliveries (
  id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, received_at INTEGER NOT NULL
) STRICT;
CREATE TABLE github_jobs (
  id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES github_repositories(workspace_id) ON DELETE CASCADE,
  trigger TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0, available_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
  stage TEXT NOT NULL DEFAULT 'Waiting for worker', lease TEXT, expires_at INTEGER,
  finished_at INTEGER, error TEXT, commit_id TEXT, pull INTEGER
) STRICT;
CREATE UNIQUE INDEX github_one_queued ON github_jobs(workspace_id) WHERE status='queued';
CREATE UNIQUE INDEX github_one_running ON github_jobs(workspace_id) WHERE status='running';
CREATE TABLE github_oauth_states (
  digest TEXT PRIMARY KEY, expires_at INTEGER NOT NULL
) STRICT;
`, `
CREATE TABLE semantic_runs (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, cache_key TEXT NOT NULL,
  provider TEXT NOT NULL, model TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('running','completed','failed')),
  created_at TEXT NOT NULL, billed_micros INTEGER NOT NULL, input_tokens INTEGER, output_tokens INTEGER,
  PRIMARY KEY(workspace_id, cache_key)
) STRICT;
CREATE TABLE semantic_claims (
  workspace_id TEXT NOT NULL, id TEXT NOT NULL, entity_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(origin IN ('agent','provider')), model TEXT, cache_key TEXT,
  category TEXT NOT NULL, claim TEXT NOT NULL, confidence TEXT NOT NULL CHECK(confidence IN ('low','medium','high')),
  source TEXT NOT NULL, evidence TEXT, state TEXT NOT NULL CHECK(state IN ('pending','accepted','dismissed')),
  created_at TEXT NOT NULL, reviewed_at TEXT,
  PRIMARY KEY(workspace_id,id),
  FOREIGN KEY(workspace_id, entity_id) REFERENCES entities(workspace_id,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX semantic_claims_entity ON semantic_claims(workspace_id,entity_id);
CREATE TABLE semantic_daily_spend (
  day TEXT PRIMARY KEY, billed_micros INTEGER NOT NULL
) STRICT;
`, `
ALTER TABLE proposals ADD COLUMN deferred_until INTEGER;
ALTER TABLE proposals ADD COLUMN edit_version INTEGER NOT NULL DEFAULT 0;
`, `
CREATE TABLE mcp_credentials (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, digest TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  last_used_at INTEGER, revoked_at INTEGER
) STRICT;
CREATE INDEX mcp_credentials_workspace ON mcp_credentials(workspace_id);
`, `${rebuild}
CREATE TABLE users (
  id TEXT PRIMARY KEY, github_id INTEGER UNIQUE, login TEXT NOT NULL, name TEXT, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE teams (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, personal_owner TEXT UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE memberships (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('owner','admin','member','viewer')), created_at INTEGER NOT NULL,
  PRIMARY KEY(team_id, user_id)
) STRICT;
CREATE INDEX memberships_user ON memberships(user_id);
CREATE TABLE sessions (
  digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE invitations (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE, digest TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK(role IN ('admin','member','viewer')), created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, accepted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  accepted_at INTEGER, revoked_at INTEGER
) STRICT;
CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY, team_id TEXT, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, detail TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX audit_team ON audit_events(team_id, id);
CREATE TABLE usage_events (
  team_id TEXT NOT NULL, metric TEXT NOT NULL, day TEXT NOT NULL, quantity INTEGER NOT NULL,
  PRIMARY KEY(team_id, metric, day)
) STRICT;
CREATE TABLE entitlements (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE, metric TEXT NOT NULL, daily_limit INTEGER,
  PRIMARY KEY(team_id, metric)
) STRICT;
CREATE TABLE worker_heartbeats (name TEXT PRIMARY KEY, at INTEGER NOT NULL, detail TEXT) STRICT;
CREATE TABLE capture_proposals (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, id TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('entity','link')), payload TEXT NOT NULL, summary TEXT NOT NULL, actor TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','accepted','dismissed')), result_id TEXT, created_at INTEGER NOT NULL,
  reviewed_by TEXT, reviewed_at INTEGER, PRIMARY KEY(workspace_id, id)
) STRICT;
CREATE TABLE work_records (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, id TEXT NOT NULL, actor TEXT NOT NULL,
  summary TEXT NOT NULL, reason TEXT NOT NULL, entities TEXT NOT NULL, paths TEXT NOT NULL, revision TEXT,
  created_at INTEGER NOT NULL, PRIMARY KEY(workspace_id, id)
) STRICT;
INSERT INTO users (id, login, name, created_at) VALUES ('local-operator', 'local', 'Local operator', unixepoch() * 1000);
INSERT INTO teams VALUES ('local', 'Local', NULL, unixepoch() * 1000);
INSERT INTO memberships VALUES ('local', 'local-operator', 'owner', unixepoch() * 1000);
ALTER TABLE workspaces ADD COLUMN team_id TEXT REFERENCES teams(id);
UPDATE workspaces SET team_id = 'local';
DROP INDEX one_demo;
CREATE UNIQUE INDEX one_demo_per_team ON workspaces(team_id) WHERE demo = 1;
CREATE INDEX workspaces_team ON workspaces(team_id);
CREATE TABLE github_repositories_next (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE, team_id TEXT NOT NULL,
  installation_id INTEGER NOT NULL, repository_id INTEGER NOT NULL,
  full_name TEXT NOT NULL, branch TEXT NOT NULL, private INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','paused','revoked')), connected_by TEXT NOT NULL, reason TEXT,
  UNIQUE(team_id, repository_id, branch)
) STRICT;
INSERT INTO github_repositories_next SELECT repo.workspace_id, COALESCE(workspace.team_id, 'local'), repo.installation_id,
  repo.repository_id, repo.full_name, repo.branch, repo.private, repo.state, repo.connected_by, NULL
  FROM github_repositories repo JOIN workspaces workspace ON workspace.id = repo.workspace_id;
DROP TABLE github_repositories;
ALTER TABLE github_repositories_next RENAME TO github_repositories;
CREATE INDEX github_installation ON github_repositories(installation_id, repository_id);
ALTER TABLE mcp_credentials ADD COLUMN scope TEXT NOT NULL DEFAULT 'read';
ALTER TABLE mcp_credentials ADD COLUMN created_by TEXT;
ALTER TABLE semantic_claims ADD COLUMN actor TEXT;
`, `
ALTER TABLE entities ADD COLUMN category TEXT;
ALTER TABLE entities ADD COLUMN archived_at TEXT;
ALTER TABLE entities ADD COLUMN merged_into TEXT;
CREATE TABLE verification_records (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, id TEXT NOT NULL, requirement_id TEXT NOT NULL,
  level TEXT NOT NULL CHECK(level IN ('unit','integration','e2e','manual','other')),
  outcome TEXT NOT NULL CHECK(outcome IN ('passed','failed','skipped')), test TEXT, commit_id TEXT, run_url TEXT,
  source TEXT NOT NULL CHECK(source IN ('ci','agent','person')), actor TEXT NOT NULL, note TEXT, fingerprint TEXT NOT NULL,
  recorded_at INTEGER NOT NULL, PRIMARY KEY(workspace_id, id)
) STRICT;
CREATE INDEX verification_requirement ON verification_records(workspace_id, requirement_id, recorded_at);
CREATE TABLE enrichment_runs (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('open','closed')), focus TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
  closed_at INTEGER, PRIMARY KEY(workspace_id, id)
) STRICT;
ALTER TABLE capture_proposals ADD COLUMN run_id TEXT;
ALTER TABLE capture_proposals ADD COLUMN duplicate_of TEXT;
CREATE TABLE linear_connections (
  team_id TEXT PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE, organization_id TEXT NOT NULL, organization TEXT NOT NULL,
  url_key TEXT, credential TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('oauth','api-key')), expires_at INTEGER,
  projects TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL CHECK(state IN ('active','revoked')), reason TEXT,
  connected_by TEXT NOT NULL, created_at INTEGER NOT NULL, synced_at INTEGER
) STRICT;
CREATE TABLE linear_issues (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE, id TEXT NOT NULL, identifier TEXT NOT NULL, title TEXT NOT NULL,
  description TEXT NOT NULL, state TEXT, url TEXT, project_id TEXT, project TEXT, updated_at TEXT, fetched_at INTEGER NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(team_id, id)
) STRICT;
CREATE UNIQUE INDEX linear_issue_identifier ON linear_issues(team_id, identifier);
CREATE TABLE issue_links (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, issue_id TEXT NOT NULL, entity_id TEXT NOT NULL,
  actor TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(workspace_id, issue_id, entity_id)
) STRICT;
CREATE TABLE issue_changes (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, identifier TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('work','pull')), reference TEXT NOT NULL, summary TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(workspace_id, identifier, kind, reference)
) STRICT;
CREATE TABLE linear_deliveries (id TEXT PRIMARY KEY, received_at INTEGER NOT NULL) STRICT;
CREATE TABLE feedback (
  id TEXT PRIMARY KEY, team_id TEXT REFERENCES teams(id) ON DELETE CASCADE, workspace_id TEXT, user_id TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('incorrect-knowledge','retrieval','confusing','bug','other')), target TEXT, message TEXT NOT NULL,
  context TEXT, source TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('open','resolved')), created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX feedback_team ON feedback(team_id, created_at);
CREATE TABLE milestones (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, name TEXT NOT NULL, at INTEGER NOT NULL, detail TEXT,
  PRIMARY KEY(workspace_id, name)
) STRICT;
CREATE TABLE setup_codes (digest TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) STRICT;
CREATE TABLE webhook_receipts (source TEXT PRIMARY KEY, at INTEGER NOT NULL, event TEXT) STRICT;
`, `
ALTER TABLE workspaces ADD COLUMN source_snapshot TEXT;
ALTER TABLE workspaces ADD COLUMN source_mode TEXT CHECK(source_mode IN ('live','archive'));
ALTER TABLE workspaces ADD COLUMN source_files TEXT;
CREATE UNIQUE INDEX workspaces_source_files ON workspaces(source_files);
ALTER TABLE sync_runs RENAME COLUMN commit_id TO revision_id;
ALTER TABLE sync_runs ADD COLUMN content_snapshot INTEGER NOT NULL DEFAULT 0;
CREATE TABLE source_blobs (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  blob TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY(workspace_id, blob)
) STRICT;
CREATE TABLE local_sync (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  paused INTEGER NOT NULL DEFAULT 0, checked_at INTEGER, error TEXT
) STRICT;
`, `
CREATE TABLE local_agents (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, client TEXT NOT NULL,
  config_path TEXT NOT NULL, entry TEXT, read_only INTEGER NOT NULL DEFAULT 1,
  connected_at INTEGER, connected_name TEXT, PRIMARY KEY(workspace_id, client)
) STRICT;
CREATE TABLE local_agent_backups (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, client TEXT NOT NULL,
  config_path TEXT NOT NULL, content TEXT, applied_hash TEXT NOT NULL, prior TEXT,
  PRIMARY KEY(workspace_id, client)
) STRICT;
`, `
CREATE TABLE index_jobs (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  actor TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
  selection TEXT NOT NULL, options TEXT NOT NULL, workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','running','paused','failed','cancelled','complete')),
  stage TEXT NOT NULL DEFAULT 'discovery', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  started_at INTEGER, finished_at INTEGER, lease TEXT, expires_at INTEGER,
  discovered INTEGER NOT NULL DEFAULT 0, processed INTEGER NOT NULL DEFAULT 0, indexed INTEGER NOT NULL DEFAULT 0,
  excluded INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0, processed_bytes INTEGER NOT NULL DEFAULT 0,
  concepts INTEGER NOT NULL DEFAULT 0, relationships INTEGER NOT NULL DEFAULT 0, error TEXT, action TEXT,
  extracted_version INTEGER
) STRICT;
CREATE INDEX index_jobs_team ON index_jobs(team_id, created_at DESC);
CREATE UNIQUE INDEX index_jobs_selection ON index_jobs(selection) WHERE status IN ('queued','running','paused','failed');
CREATE TABLE index_manifest (
  job_id TEXT NOT NULL REFERENCES index_jobs(id) ON DELETE CASCADE, path TEXT NOT NULL, size INTEGER NOT NULL,
  signature TEXT NOT NULL, scan TEXT NOT NULL, parsed INTEGER NOT NULL DEFAULT 0, blob TEXT, data TEXT, dependency TEXT,
  concepts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(job_id,path)
) WITHOUT ROWID, STRICT;
CREATE INDEX index_manifest_queue ON index_manifest(job_id,parsed,path);
CREATE TABLE index_blobs (
  job_id TEXT NOT NULL REFERENCES index_jobs(id) ON DELETE CASCADE, blob TEXT NOT NULL, content TEXT NOT NULL,
  PRIMARY KEY(job_id,blob)
) WITHOUT ROWID, STRICT;
CREATE TABLE index_edges (
  job_id TEXT NOT NULL REFERENCES index_jobs(id) ON DELETE CASCADE, source_id TEXT NOT NULL, target_id TEXT NOT NULL, label TEXT NOT NULL,
  PRIMARY KEY(job_id,source_id,target_id,label)
) WITHOUT ROWID, STRICT;
CREATE TABLE index_preferences (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE, options TEXT NOT NULL
) STRICT;
ALTER TABLE index_jobs ADD COLUMN refresh INTEGER NOT NULL DEFAULT 0;
ALTER TABLE index_jobs ADD COLUMN changed_paths TEXT;
CREATE TABLE index_file_cache (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, path TEXT NOT NULL, signature TEXT NOT NULL,
  size INTEGER NOT NULL, version INTEGER NOT NULL, dependency TEXT NOT NULL, concepts INTEGER NOT NULL,
  PRIMARY KEY(workspace_id,path)
) WITHOUT ROWID, STRICT;
CREATE INDEX entity_browse ON entities(workspace_id,(extractor_key IS NOT NULL),name COLLATE NOCASE,id) WHERE archived_at IS NULL;
CREATE INDEX entity_active_kind ON entities(workspace_id,kind,verification) WHERE archived_at IS NULL;
`, `
ALTER TABLE index_manifest ADD COLUMN entities TEXT;
ALTER TABLE index_file_cache ADD COLUMN config INTEGER NOT NULL DEFAULT 0;
UPDATE index_file_cache SET config = json_extract(dependency,'$.config') IS NOT NULL;
CREATE INDEX index_file_cache_config ON index_file_cache(workspace_id) WHERE config=1;
CREATE TABLE index_imports (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, source TEXT NOT NULL, target TEXT NOT NULL,
  PRIMARY KEY(workspace_id,source,target)
) WITHOUT ROWID, STRICT;
CREATE INDEX index_imports_target ON index_imports(workspace_id,target);
CREATE TABLE index_job_imports (
  job_id TEXT NOT NULL REFERENCES index_jobs(id) ON DELETE CASCADE, source TEXT NOT NULL, target TEXT NOT NULL,
  PRIMARY KEY(job_id,source,target)
) WITHOUT ROWID, STRICT;
CREATE TABLE index_graph (workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE, version INTEGER NOT NULL) STRICT;
CREATE INDEX relationships_target ON relationships(workspace_id,target_id);
`, `
CREATE TABLE index_specifiers (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, stem TEXT NOT NULL, source TEXT NOT NULL,
  PRIMARY KEY(workspace_id,stem,source)
) WITHOUT ROWID, STRICT;
CREATE INDEX index_specifiers_source ON index_specifiers(workspace_id,source);
ALTER TABLE index_graph ADD COLUMN specifiers INTEGER NOT NULL DEFAULT 0;
DROP INDEX index_jobs_selection;
CREATE UNIQUE INDEX index_jobs_selection ON index_jobs(selection) WHERE status IN ('queued','running','paused','failed') AND refresh=0;
CREATE INDEX index_jobs_workspace ON index_jobs(workspace_id,status) WHERE workspace_id IS NOT NULL;
ALTER TABLE workspaces ADD COLUMN staging INTEGER NOT NULL DEFAULT 0;
`, `
ALTER TABLE index_jobs ADD COLUMN published INTEGER NOT NULL DEFAULT 0;
-- Batches are read through the primary key with a path cursor; this index only added write cost per parsed file.
DROP INDEX index_manifest_queue;
`, `
-- Optional local semantic intelligence. Vectors are derived data keyed by model and a hash of the embedded text.
CREATE TABLE semantic_settings (
  id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0, model TEXT NOT NULL, device TEXT NOT NULL DEFAULT 'auto',
  threads INTEGER NOT NULL DEFAULT 0, calibration TEXT, downloads TEXT, updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE embeddings (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, model TEXT NOT NULL, entity_id TEXT NOT NULL,
  hash TEXT NOT NULL, vector BLOB NOT NULL, PRIMARY KEY(workspace_id, model, entity_id)
) WITHOUT ROWID, STRICT;
CREATE TABLE semantic_state (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, model TEXT NOT NULL, stamp TEXT, total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending', error TEXT, started_at INTEGER, updated_at INTEGER NOT NULL,
  PRIMARY KEY(workspace_id, model)
) STRICT;
`, `
ALTER TABLE index_jobs ADD COLUMN github_job_id INTEGER REFERENCES github_jobs(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX index_jobs_github ON index_jobs(github_job_id) WHERE github_job_id IS NOT NULL;
`, `
ALTER TABLE workspaces ADD COLUMN graph_version INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER graph_entity_added AFTER INSERT ON entities BEGIN
  UPDATE workspaces SET graph_version=graph_version+1 WHERE id=NEW.workspace_id;
END;
CREATE TRIGGER graph_entity_changed AFTER UPDATE OF name,description,observed,sources,verification,parent_id,archived_at ON entities BEGIN
  UPDATE workspaces SET graph_version=graph_version+1 WHERE id=NEW.workspace_id;
END;
CREATE TRIGGER graph_entity_removed AFTER DELETE ON entities BEGIN
  UPDATE workspaces SET graph_version=graph_version+1 WHERE id=OLD.workspace_id;
END;
CREATE TRIGGER graph_link_added AFTER INSERT ON relationships BEGIN
  UPDATE workspaces SET graph_version=graph_version+1 WHERE id=NEW.workspace_id;
END;
CREATE TRIGGER graph_link_changed AFTER UPDATE ON relationships BEGIN
  UPDATE workspaces SET graph_version=graph_version+1 WHERE id IN (OLD.workspace_id,NEW.workspace_id);
END;
CREATE TRIGGER graph_link_removed AFTER DELETE ON relationships BEGIN
  UPDATE workspaces SET graph_version=graph_version+1 WHERE id=OLD.workspace_id;
END;
`, `
ALTER TABLE local_agents ADD COLUMN context_at INTEGER;
ALTER TABLE semantic_state ADD COLUMN backend TEXT;
`, `
CREATE TABLE project_appearance (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  display_name TEXT,
  icon_mode TEXT NOT NULL DEFAULT 'automatic' CHECK (icon_mode IN ('automatic','image','emoji','initials','generic')),
  emoji TEXT,
  version INTEGER NOT NULL DEFAULT 0,
  custom_image BLOB,
  auto_image BLOB,
  auto_revision TEXT,
  checked_at INTEGER
);
`, `
ALTER TABLE project_appearance ADD COLUMN candidates TEXT;
ALTER TABLE project_appearance ADD COLUMN selected_source TEXT;
ALTER TABLE project_appearance ADD COLUMN selected_reason TEXT;
`, `
CREATE TABLE agent_sessions (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL, actor_id TEXT NOT NULL, updated_by TEXT NOT NULL, agent_id TEXT, client_id TEXT,
  title TEXT NOT NULL, objective TEXT NOT NULL, task TEXT,
  status TEXT NOT NULL CHECK(status IN ('active','completed','archived')),
  starting_snapshot TEXT, latest_snapshot TEXT,
  version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id,id)
) STRICT;
CREATE INDEX agent_sessions_recent ON agent_sessions(workspace_id,status,updated_at DESC);
CREATE TABLE agent_session_events (
  id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, session_id TEXT NOT NULL,
  actor_id TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL,
  source_refs TEXT NOT NULL, snapshot TEXT, created_at TEXT NOT NULL,
  FOREIGN KEY(workspace_id,session_id) REFERENCES agent_sessions(workspace_id,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX agent_session_events_recent ON agent_session_events(workspace_id,session_id,id DESC);
CREATE TABLE agent_handoffs (
  workspace_id TEXT NOT NULL, id TEXT NOT NULL, session_id TEXT NOT NULL,
  actor_id TEXT NOT NULL, updated_by TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('open','resumed','completed','archived')),
  version INTEGER NOT NULL DEFAULT 1, data TEXT NOT NULL, source_refs TEXT NOT NULL,
  snapshot TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id,id),
  FOREIGN KEY(workspace_id,session_id) REFERENCES agent_sessions(workspace_id,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX agent_handoffs_recent ON agent_handoffs(workspace_id,status,updated_at DESC);
CREATE TABLE agent_handoff_revisions (
  workspace_id TEXT NOT NULL, handoff_id TEXT NOT NULL, version INTEGER NOT NULL,
  actor_id TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id,handoff_id,version),
  FOREIGN KEY(workspace_id,handoff_id) REFERENCES agent_handoffs(workspace_id,id) ON DELETE CASCADE
) STRICT;
`, `
ALTER TABLE local_agents ADD COLUMN generation TEXT NOT NULL DEFAULT '';
`, `
ALTER TABLE proposals ADD COLUMN original_patch TEXT;
ALTER TABLE proposals ADD COLUMN agent_actor TEXT;
ALTER TABLE proposals ADD COLUMN agent_run_id TEXT;
ALTER TABLE semantic_claims ADD COLUMN run_id TEXT;
CREATE TABLE proposal_reviews (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('capture','update','interpretation')),
  proposal_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  original TEXT NOT NULL,
  reviewed TEXT NOT NULL,
  original_sources TEXT NOT NULL,
  sources TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  outcome TEXT CHECK(outcome IN ('accepted','dismissed')),
  result_id TEXT,
  PRIMARY KEY(workspace_id,kind,proposal_id)
) STRICT;
`, `
ALTER TABLE local_agents ADD COLUMN granted_by TEXT;
ALTER TABLE local_agents ADD COLUMN grant_expires INTEGER;
ALTER TABLE proposal_reviews ADD COLUMN delegated_grant TEXT;
CREATE TABLE proposal_edit_leases (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, proposal_id TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL, expires_at INTEGER NOT NULL,
  PRIMARY KEY(workspace_id,kind,proposal_id,id)
) STRICT;
CREATE TABLE enrichment_progress (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, run_id TEXT NOT NULL,
  before_coverage TEXT NOT NULL, after_coverage TEXT, summary TEXT, uncertainties TEXT,
  PRIMARY KEY(workspace_id,run_id)
) STRICT;
CREATE TABLE knowledge_protection (
  workspace_id TEXT NOT NULL, entity_id TEXT NOT NULL, actor TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(workspace_id,entity_id),
  FOREIGN KEY(workspace_id,entity_id) REFERENCES entities(workspace_id,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE knowledge_operations (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL, grant_id TEXT NOT NULL, client TEXT NOT NULL, actor TEXT NOT NULL, granted_by TEXT NOT NULL,
  request_id TEXT NOT NULL, request_hash TEXT NOT NULL, session_id TEXT, run_id TEXT, reason TEXT NOT NULL,
  created_at INTEGER NOT NULL, changes TEXT NOT NULL,
  PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,grant_id,request_id)
) STRICT;
CREATE INDEX knowledge_operations_recent ON knowledge_operations(workspace_id,created_at DESC,id);
CREATE TABLE knowledge_undos (
  workspace_id TEXT NOT NULL, operation_id TEXT NOT NULL, ordinal INTEGER NOT NULL, actor TEXT NOT NULL,
  reason TEXT NOT NULL, created_at INTEGER NOT NULL, resulting_revision INTEGER NOT NULL,
  PRIMARY KEY(workspace_id,operation_id,ordinal),
  FOREIGN KEY(workspace_id,operation_id) REFERENCES knowledge_operations(workspace_id,id) ON DELETE CASCADE
) STRICT;
`, `
CREATE TABLE intel_files (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, path TEXT NOT NULL, blob TEXT NOT NULL,
  analyzer INTEGER NOT NULL, linked INTEGER NOT NULL DEFAULT 0, generation INTEGER NOT NULL, targets TEXT NOT NULL DEFAULT '[]',
  data TEXT NOT NULL, PRIMARY KEY(workspace_id,path)
) WITHOUT ROWID, STRICT;
CREATE TABLE intel_symbols (
  workspace_id TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, line INTEGER NOT NULL,
  end_line INTEGER NOT NULL, exported INTEGER NOT NULL, summary TEXT NOT NULL, PRIMARY KEY(workspace_id,path,name),
  FOREIGN KEY(workspace_id,path) REFERENCES intel_files(workspace_id,path) ON DELETE CASCADE
) WITHOUT ROWID, STRICT;
CREATE INDEX intel_symbols_name ON intel_symbols(workspace_id,name COLLATE NOCASE);
CREATE TABLE intel_edges (
  workspace_id TEXT NOT NULL, path TEXT NOT NULL, source TEXT NOT NULL, target_path TEXT NOT NULL, target TEXT NOT NULL,
  kind TEXT NOT NULL, resolution TEXT NOT NULL, line INTEGER NOT NULL, detail TEXT NOT NULL,
  FOREIGN KEY(workspace_id,path) REFERENCES intel_files(workspace_id,path) ON DELETE CASCADE
) STRICT;
CREATE INDEX intel_edges_from ON intel_edges(workspace_id,path,source);
CREATE INDEX intel_edges_to ON intel_edges(workspace_id,target_path,target) WHERE target_path<>'';
CREATE TABLE intel_entries (
  workspace_id TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, line INTEGER NOT NULL,
  target_path TEXT NOT NULL, target TEXT NOT NULL, basis TEXT NOT NULL, evidence TEXT NOT NULL, data TEXT NOT NULL,
  FOREIGN KEY(workspace_id,path) REFERENCES intel_files(workspace_id,path) ON DELETE CASCADE
) STRICT;
CREATE INDEX intel_entries_path ON intel_entries(workspace_id,path);
CREATE TABLE intel_state (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE, generation INTEGER NOT NULL,
  config TEXT NOT NULL, updated_at INTEGER NOT NULL, stats TEXT NOT NULL
) STRICT;
CREATE TABLE intel_synthesis (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, kind TEXT NOT NULL, key TEXT NOT NULL,
  basis TEXT NOT NULL, generation INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(workspace_id,kind,key)
) WITHOUT ROWID, STRICT;
`, `
CREATE TABLE intel_jobs (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL, analyzer INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','running','paused','cancelled','failed','ready')),
  phase TEXT NOT NULL CHECK(phase IN ('analysis','linking','synthesis')),
  owner TEXT, lease_until INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL, synthesis_stage INTEGER NOT NULL DEFAULT 0, parse_after TEXT NOT NULL DEFAULT '', compact TEXT, standard TEXT
) STRICT;
CREATE INDEX intel_files_link_queue ON intel_files(workspace_id,linked,path);
CREATE INDEX intel_entries_target ON intel_entries(workspace_id,target_path);
CREATE INDEX sync_runs_workspace_latest ON sync_runs(workspace_id,id DESC);
ALTER TABLE intel_files ADD COLUMN unavailable INTEGER NOT NULL DEFAULT 0;
ALTER TABLE intel_files ADD COLUMN symbol_count INTEGER NOT NULL DEFAULT 0;
CREATE TABLE intel_file_cache (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  path TEXT NOT NULL, blob TEXT NOT NULL, analyzer INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(workspace_id,path,blob,analyzer)
) WITHOUT ROWID, STRICT;
CREATE INDEX intel_files_progress ON intel_files(workspace_id,path,blob,analyzer,linked,unavailable,symbol_count);
`, `
-- Link checkpoints change independently of large per-file analysis payloads.
CREATE TABLE intel_links (
  workspace_id TEXT NOT NULL, path TEXT NOT NULL, linked INTEGER NOT NULL DEFAULT 0,
  targets TEXT NOT NULL DEFAULT '[]', PRIMARY KEY(workspace_id,path),
  FOREIGN KEY(workspace_id,path) REFERENCES intel_files(workspace_id,path) ON DELETE CASCADE
) WITHOUT ROWID, STRICT;
INSERT INTO intel_links SELECT workspace_id,path,linked,targets FROM intel_files;
CREATE INDEX intel_links_queue ON intel_links(workspace_id,linked,path);
DROP INDEX intel_files_link_queue;
`, `
-- Status and evidence joins need only the published identity of a file.
CREATE INDEX file_index_blob_lookup ON file_index(workspace_id,path,blob);
`, `
CREATE INDEX review_maintenance_candidates ON entities(workspace_id) WHERE archived_at IS NULL
  AND (extractor_key IS NULL OR kind IN ('decision','requirement'));
CREATE INDEX archived_entity_browse ON entities(workspace_id,name COLLATE NOCASE,id) WHERE archived_at IS NOT NULL;
`, `
CREATE TABLE intel_behavior_summaries (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  path TEXT NOT NULL, name TEXT NOT NULL,
  profile TEXT NOT NULL, artifact_id TEXT NOT NULL,
  derived_revision INTEGER NOT NULL, derived_source TEXT,
  payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) <= 65536),
  PRIMARY KEY(workspace_id,path,name)
) WITHOUT ROWID, STRICT;
`, `
-- Derived artifacts are disposable. A format check also rejects writes by an old process
-- that opened the database before the migration and still holds a connection.
DROP TABLE intel_behavior_summaries;
CREATE TABLE intel_behavior_summaries (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  path TEXT NOT NULL, name TEXT NOT NULL,
  profile TEXT NOT NULL CHECK(coalesce(json_type(profile, '$.format') = 'integer' AND json_extract(profile, '$.format') >= 2, 0)),
  artifact_id TEXT NOT NULL,
  derived_revision INTEGER NOT NULL, derived_source TEXT,
  payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) <= 65536),
  PRIMARY KEY(workspace_id,path,name)
) WITHOUT ROWID, STRICT;
`, `
ALTER TABLE intel_edges ADD COLUMN site INTEGER NOT NULL DEFAULT 0;
CREATE INDEX intel_entries_name ON intel_entries(workspace_id,name COLLATE NOCASE);
CREATE INDEX intel_entries_type ON intel_entries(workspace_id,type,path,line,name);
`];
