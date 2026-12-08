# Security and privacy

Report a suspected vulnerability privately to a Sembrel maintainer. Once the preview repository has GitHub private
vulnerability reporting enabled, use **Security → Report a vulnerability** there. Include the affected version,
impact, and a description using synthetic data. Keep private source, credentials, databases, and logs out of public issues.

## Trust boundaries

- Local mode binds to loopback. The access key signs in the local operator. Same-origin requests and repository roles
  protect native dialogs, editor operations, configuration writes, and source reads. A process running as the same OS
  user can read the data directory and use trusted stdio. Protect the host account and the data directory.
- Hosted requests resolve the repository, team, and membership. GitHub webhooks are authenticated and remote MCP/CI
  credentials are scoped to one repository. Use TLS through a trusted proxy and configure the expected public origin.
- Indexers read repository data. They do not run build scripts, project hooks, or instructions from the repository.
  Filesystem walks skip links, and ZIP entries are read in memory with size and path checks. Ignore rules and sensitive-file
  filters reduce exposure, but are not a substitute for choosing a safe indexing scope.
- Repository text, agent submissions, and remote issue content are untrusted evidence. Agent submissions cannot approve
  intent or grant access. Test outcomes are attributed claims tied to a revision. Review important changes in Sembrel.
- Local embeddings need no external inference service. Model installation downloads assets only after consent. External
  coding clients can forward the context they receive to their own providers under their own settings. Optional provider
  analysis inside Sembrel is restricted to explicit requests using public GitHub observations.
- SQLite and model caches live on the host. Database backups and portable exports can contain indexed source and reviewed
  knowledge. Store backups and keys privately. Local SQLite is designed for one host, with a web process and a worker.

- Code intelligence reads only published index content: retained blobs, Git objects, or a live file whose hash still matches the
  index. It parses with the TypeScript parser, resolves imports only among indexed paths, and never reads `node_modules`, runs
  scripts or loads compiler plugins. Files the index excludes, such as `.env` and credential-like names, are not analysed. Symbol
  ids are looked up in the workspace's own rows, so a crafted path or another workspace's id returns nothing. Comments and strings are
  data: they cannot change analysis, permissions or knowledge, and quoted comments are labelled untrusted. Per-file and per-function
  budgets bound parser work; exceeding one is recorded and partial results are kept.

- Symbolic concept queries select a reviewed bundled semantic profile. Repositories cannot supply or activate a knowledge
  pack. The offline acquisition command accepts a bounded local copy of a pinned specification and produces data under a
  closed schema. Its interpretation grants no execution or network capability. Applying a contract yields revision-scoped
  evidence under the existing repository read role. [Semantic acquisition](docs/semantic-acquisition.md#security-and-licensing)

- Behavioral summaries and typed semantic findings withhold derived string contents while retaining response-local identity.
  The persistent summary cache stores this projected form and rejects obsolete artifact versions. Original indexed source,
  old database pages, backups and external client logs have their own retention boundaries.
  [Disclosure and cache migration](docs/cognition-disclosure.md)

See [RELEASE.md](RELEASE.md) for the preview audit and remaining deployment checks.
