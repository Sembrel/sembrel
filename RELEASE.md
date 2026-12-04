# Developer preview release checklist

The confirmed organization is [sembrel](https://github.com/sembrel). The intended repository name is `sembrel/sembrel`.
The GitHub API did not return a public repository during verification. The website origin remains operator-configured.

## Publication gates

- Approve the license and third-party notices. Confirm the right to publish the tracked graph screenshots and fonts.
  Use Fieldnotes or another synthetic demo for public preview screenshots.
- Review the exact commit and ref list before authorizing a push. The scan found browser artifacts under historical
  local tool checkpoint refs, including console logs, page snapshots and screenshots. They are outside the two commits
  reachable from `main` at audit time. Keep local checkpoint refs private and publish only a reviewed branch.
- The current tree and reachable Git objects were checked for common token/private-key signatures and database,
  model, archive and environment filenames. Only the environment template was expected for active configuration.
  Pattern matching cannot establish that prose, arbitrary strings or images are safe. Review flagged paths and
  any historical captures needed for release. If a real credential is found, revoke and rotate it, then obtain approval
  for a clean release branch or targeted history cleanup and verify the resulting refs.
- Run the check workflow on the exact release commit. The checked-in Windows/Linux matrix runs tests, type checking,
  lint, build, structural retrieval and the offline MCP harness. It does not download models or run paid agents.
- Enable GitHub private vulnerability reporting and branch protection after publication is authorized. Use the
  [security policy](SECURITY.md) and [contributing guide](CONTRIBUTING.md) in the preview.
- Confirm the hosted origin only if launching a hosted preview. Confirm Docker and the live GitHub App checks below.

## License options for the owner

| Option | Distribution, contribution and hosting implications |
| --- | --- |
| MIT | Allows commercial use, redistribution and hosted offerings with notice preservation. Simple integration and contributor expectations. [License text](https://opensource.org/license/mit) |
| Apache-2.0 | Permissive commercial distribution and hosting with explicit patent grants and redistribution notices, including notices on modified files. Its contribution terms have an inbound licensing default. [License text](https://www.apache.org/licenses/LICENSE-2.0.html) |
| AGPL-3.0 | Permits commercial use. Its network clause requires an offer of corresponding source to users interacting remotely with a modified version. Review integration and contributor expectations before adopting it. [License text](https://www.gnu.org/licenses/agpl-3.0.html) |
| Business Source License 1.1 | Source-available terms grant non-production use and can add a defined production-use grant. Commercial licensing may be needed outside that grant until the change date. Choose the grant, change license, and contribution terms with counsel. [License text](https://mariadb.com/bsl11/) |

No project license has been applied. Before accepting contributions, decide whether normal inbound licensing is sufficient
or whether a separate agreement is needed for a future dual-licensed hosted product.

## Deployment verification

The local Windows launcher uses the existing Node web app and background services. A lightweight signed launcher could
bundle Node and manage startup, upgrades, and the browser URL. Tauri adds WebView and a Node sidecar; Electron bundles a
browser runtime. Keep the Node installation path for the preview. Signed installers, macOS launch verification, and
desktop updates are separate release gates.

- **Container.** From a disposable checkout, build `docker build -t sembrel-preview .`. Start a disposable local-mode
  instance with `docker run --rm -p 127.0.0.1:3030:3000 sembrel-preview`. Check `/api/health` and `/about`.
  For hosted validation, configure a separate App and persistent test volume as described in the
  [deployment guide](README.md#deploy-a-public-beta). Check the worker heartbeat, health, and restart persistence.
- **GitHub App.** After authorization, register the App on a disposable installation, configure exact callback, setup
  and webhook URLs, and put the private key outside the checkout. Sign in as an authorized user, install on one
  disposable private repository, select the branch, and verify the indexed commit and cited blobs. Push and merge
  changes, redeliver one signed event, restart the worker while sync is queued, then uninstall and verify access stops.
- **Agents.** Use a disposable repository and client profile. Preview and approve the project entry, check the launcher,
  then list tools and request task context. Record the client, scope, handshake and successful tool call separately.
  Allowing a client to send repository context to its provider is a separate decision from connecting Sembrel MCP.

Docker and live GitHub App delivery were unavailable in the Windows preview environment. Fixture tests cover GitHub
authorization, signed webhooks, retries, and indexed provenance.

The Windows integration pass used scratch configurations. Claude Code's project entry showed pending approval, and the
same launcher completed a real handshake through a scratch local entry. OpenCode's isolated server reported the project
entry connected. Codex loaded the trusted scratch project and its app server called `get_task_context` without starting
a model turn. VS Code/Copilot and Cursor did not complete native sessions. A separate SDK client queried live production
Streamable HTTP with both credential formats and got hybrid CPU context.
