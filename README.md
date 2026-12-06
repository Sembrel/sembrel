<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/readme/hero-dark.png">
    <img src="design/readme/hero-light.png" alt="Sembrel. Read between the lines of code. The free and open-source knowledge layer for agentic software development." width="960">
  </picture>
</h1>

<p align="center">
  <a href="LICENSE"><img alt="AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-303036?logo=gnu&amp;style=flat-square"></a>
  <a href="#architecture"><img alt="Local-first" src="https://img.shields.io/badge/architecture-local--first-303036?style=flat-square"></a>
  <a href="#agent-integration"><img alt="Model Context Protocol" src="https://img.shields.io/badge/integration-MCP-303036?logo=modelcontextprotocol&amp;style=flat-square"></a>
  <a href="RELEASE.md"><img alt="Developer preview" src="https://img.shields.io/badge/status-developer%20preview-303036?style=flat-square"></a>
  <a href="SEMANTIC.md"><img alt="On-device semantic retrieval" src="https://img.shields.io/badge/semantic%20retrieval-on--device-303036?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://github.com/sembrel/sembrel/actions/workflows/checks.yml"><img alt="GitHub Actions checks" src="https://img.shields.io/github/actions/workflow/status/sembrel/sembrel/checks.yml?branch=main&amp;logo=githubactions&amp;color=303036&amp;style=flat-square"></a>
  <a href="https://github.com/sembrel/sembrel"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Sembrel/sembrel?logo=github&amp;color=303036&amp;style=flat-square"></a>
  <a href="https://github.com/sembrel/sembrel/forks"><img alt="GitHub forks" src="https://img.shields.io/github/forks/Sembrel/sembrel?logo=github&amp;color=303036&amp;style=flat-square"></a>
</p>

<p align="center">
  <a href="#getting-started">Get started</a> ·
  <a href="#features">Features</a> ·
  <a href="#agent-integration">Agent integration</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#contributing">Contribute</a>
</p>

## Software understood

Git preserves your code. Sembrel preserves your understanding of it.

Sembrel connects implementation, product intent, architecture, and verification into a living model backed by source evidence. Open a project to see how it works, why it behaves that way, and what a change could affect. Each new coding-agent session can start from the same requirements, decisions, and source references. Reviewed discoveries stay with the project for the next session.

**Your code. Your knowledge. Your machine.**

[![Fieldnotes product atlas showing the approved draft requirement, observed implementation, cited source, and relationships](public/preview/fieldnotes.png)](public/preview/fieldnotes.png)

*Fieldnotes, the bundled sample. The atlas places approved intent beside implementation evidence and links both to the rest of the project.*

## Getting started

Use **Node.js 24 or newer** and Git to clone the source. Windows is the verified local developer-preview platform. See the [release checklist](RELEASE.md) for platform and distribution status.

```powershell
git clone https://github.com/sembrel/sembrel.git
cd sembrel
npm ci
npm run sembrel -- key
npm run local
```

1. Open [127.0.0.1:3000](http://127.0.0.1:3000) and unlock with the installation key printed in your terminal.
2. Choose **Open a local project** and select a folder, files, or a ZIP. Use **Preview scope** before opening a large folder, or open **Fieldnotes** to explore the sample.
3. Open **Agents** inside your project, select your client, and review and approve the project configuration preview.

For a production local run, stop the development service, then run:

```powershell
npm run build
npm run local -- --production
```

The launcher starts the loopback web service, file watcher, and indexing worker together. See [Troubleshooting](TROUBLESHOOTING.md) for help and the [operator guide](docs/operator-guide.md) for hosted setup.

## Features

- **Keep the model up to date.** Stream large local, committed, and ZIP imports through resumable indexing jobs. Live folders refresh incrementally, GitHub repositories sync through a scoped integration, and evidence stays traceable to the indexed snapshot or commit.
- **Keep intent with the code.** Record features, systems, requirements, decisions, and relationships. Open **Coverage** to inspect linked tests and submitted results alongside human-approved intent.
- **Understand code before anyone explains it.** From TypeScript and JavaScript source alone, Sembrel resolves symbols and calls, reconstructs behaviour paths, and proposes subsystems, feature candidates, patterns and candidate invariants. Every claim cites source and says how it was inferred. See [code intelligence](docs/code-intelligence.md).
- **Start a task with project context.** Retrieve relevant requirements, decisions, files, and tests through MCP, the CLI, or the web app under an explicit token budget.
- **Search by meaning on your device.** With an explicitly downloaded model, hybrid retrieval adds local embeddings and can calibrate the inference backend. Structural retrieval remains available without a model or GPU.
- **Explore the architecture.** Open one area at a time, drill into its groups and concepts, and follow dependencies, behaviour paths and change impact from any concept. Select a relationship to see its evidence, origin and direction.
- **Trace the impact of a change.** See mapped dependents, linked requirements, architectural decisions, and tests. Review stale evidence and potential intent drift as distinct signals.
- **Keep agent discoveries reviewable.** Agents can propose decisions and relationships or record work with attribution and source references. Approved knowledge changes through human review.

<a href="design/graph/explorer-dark-scope.png">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/graph/explorer-dark-scope.png">
  <img src="design/graph/explorer-light-scope.png" alt="Sembrel's architecture explorer showing the groups of one area in a synthetic 10,000-concept workspace, with the area's grouping basis in the inspector" width="960">
</picture>
</a>

*The architecture explorer opened on one area of a synthetic 10,000-concept workspace. Each scope is laid out on its own, so it stays readable at any repository size.*

## Agent integration

Sembrel previews the project-scoped configuration it will write. Approve the change in Sembrel, then trust or approve the entry in the client as required. **Test connection** checks the isolated launcher. A native client handshake and a successful context request are recorded separately.

Managed connections default to Read-only. Choose **Read & contribute** for proposals and memory, or explicitly grant
**Full access** for time-limited or persistent delegated knowledge edits. Grants are local, repository-scoped and
revocable. Review [the MCP tool families and permission matrix](docs/mcp-operations.md) before delegating.


| Client | Documented preview evidence |
| --- | --- |
| Claude Code | Project entry showed pending approval. A scratch local entry completed a real MCP handshake. |
| Codex | Trusted scratch project loaded Sembrel and its app server called `get_task_context`. |
| OpenCode | The isolated server reported the project entry connected. |
| Cursor | Project configuration supported. Native session remains unverified. |
| VS Code / GitHub Copilot | Project configuration supported. Native session remains unverified. |

Ask the agent to call `get_task_context` before changing draft behavior. The MCP tool arguments for the Fieldnotes example are:

```json
{
  "task": "Keep new notes as private drafts",
  "budget": 600
}
```

Read `requirements[].basis` for approved intent and `requirements[].coverage.status` for verification evidence. The test fixture returns an approved draft requirement with coverage status `evidence` and the **Private by default** decision. Check `budget.used`; when `budget.complete` is false, use `expand_context` with the relevant IDs from `omitted`. Request approval before enabling proposal access and review submitted knowledge in **Change review**.

[Client evidence](RELEASE.md#deployment-verification) · [CLI and MCP reference](docs/operator-guide.md#connect-a-coding-agent) · [Task-context contract test](tests/sema.test.ts)

[![Fieldnotes task context showing an approved private-draft requirement, its source citation, and the structural retrieval budget](design/readme/fieldnotes-task-context.png)](design/readme/fieldnotes-task-context.png)

*The same draft task in the web app. The response shows its retrieval mode, token budget, approved intent, and indexed evidence.*

### Carry context between agents

Open **Project context** for a compact, source-backed briefing or an unfinished handoff. Connected agents can orient with `get_project_briefing`, then use `get_task_context` for the actual task. With proposal access, agents can save findings, verification, and handoffs using `manage_session`; another client can retrieve them with `get_session_context`. Handoff text is unverified and changed source references are flagged. Reviewed knowledge still goes through **Change review**.

Use **Coverage** to find gaps worth investigating rather than judging understanding by indexing completeness. See the [operator guide](docs/operator-guide.md#transfer-work-between-clients) for a two-client walkthrough.

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/readme/architecture-dark.png">
  <img src="design/readme/architecture-light.png" alt="Local files, Git and archives feed the indexing engine. GitHub sync also feeds the SQLite knowledge model. Structural and optional hybrid retrieval serve MCP, CLI, and web interfaces used by developers and coding agents." width="960">
</picture>

Indexing publishes a complete source revision for retrieval. The knowledge model keeps observed implementation, human-approved intent, and verification evidence distinct. See [Architecture](ARCHITECTURE.md) for boundaries, storage, and synchronization.

### How knowledge improves

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/readme/knowledge-loop-dark.png">
  <img src="design/readme/knowledge-loop-light.png" alt="An agent retrieves context, changes software, and proposes knowledge. Sembrel observes the changes through indexing. A human reviews proposals, and future agents can retrieve the approved knowledge." width="960">
</picture>

An agent retrieves context before making a change. After indexing observes the change, the agent can submit an evidence-backed proposal. Once a person approves it, later sessions can retrieve that knowledge.

## Benchmarks

### Indexing

| Synthetic workload | Observed result |
| --- | ---: |
| Initial index, 100,000 files | 119.89 s |
| Peak indexing memory | 421 MiB |
| Single-file refresh | 101 ms |

Single Windows 11 laptop run with an Intel Core i5-1335U, 63.7 GiB RAM, Node 26.13, and four parser workers. See [local indexing methodology](LOCAL-PERFORMANCE.md) and [graph performance](GRAPH-PERFORMANCE.md).

### Retrieval

| Mode | Essential-file recall |
| --- | ---: |
| Lexical | 58% |
| Structural | 86% |
| Hybrid · BGE on CPU | **94%** |

Twelve holdout tasks at the same **1,800-token** budget, on the documented evaluation fixtures. This measures retrieval recall. See [evaluation methodology](EVALUATION.md) and [local model and hardware details](SEMANTIC.md).

### Interface responsiveness

| Navigation between views | Observed result |
| --- | ---: |
| Visible acknowledgement, median / p95 | 14 ms / 23 ms |
| Slowest click to next paint | 80 ms |
| Clicks acknowledged within 100 ms | All |

Production build on the Fieldnotes sample at 1440×900, nine views, 18–36 clicks each, same laptop. Links, the command palette, shortcuts and back and forward share one navigation path, and actions show progress on the control that started them. See [navigation performance](NAVIGATION-PERFORMANCE.md).

## Documentation

- [Architecture](ARCHITECTURE.md) and [analysis scope](docs/operator-guide.md#analysis-scope)
- [Local operations, hosted deployment, and CLI reference](docs/operator-guide.md)
- [Code intelligence](docs/code-intelligence.md), [semantic retrieval](SEMANTIC.md) and [evaluation](EVALUATION.md)
- [Local indexing](LOCAL-PERFORMANCE.md), [graph](GRAPH-PERFORMANCE.md) and [navigation](NAVIGATION-PERFORMANCE.md) performance
- [Troubleshooting](TROUBLESHOOTING.md), [migration from Sema](MIGRATION.md), and [release checklist](RELEASE.md)

## Contributing

Read the [contribution guide](CONTRIBUTING.md) and [roadmap](ROADMAP.md). File bugs and feature suggestions in [Issues](https://github.com/sembrel/sembrel/issues), or start a conversation in [Discussions](https://github.com/sembrel/sembrel/discussions). Report security issues through the [security policy](SECURITY.md).

If Sembrel helps you understand your software, consider giving the project a star.

<!--
## Star History

Enable after publication when there is useful public history. Verify both chart responses first.
<a href="https://www.star-history.com/?repos=sembrel%2Fsembrel&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=sembrel/sembrel&amp;type=date&amp;theme=dark">
    <img alt="Star history for sembrel/sembrel" src="https://api.star-history.com/chart?repos=sembrel/sembrel&amp;type=date">
  </picture>
</a>
-->

## License

Sembrel is free and open-source software under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). The complete local application is free to use, including commercially. Covered distributed derivatives must comply with the AGPL. If users interact remotely with a covered modified version, offer them the corresponding source as required by section 13.

You retain control of your private repositories and knowledge. Indexing a repository does not automatically change its license. See [Licensing](LICENSING.md) and [third-party notices](THIRD_PARTY_NOTICES.md).
