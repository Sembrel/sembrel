# Developer preview release checklist

The confirmed organization is [sembrel](https://github.com/sembrel). The intended repository name is `sembrel/sembrel`.
The GitHub API did not return a public repository during verification. The website origin remains operator-configured.

## Publication gates

- Verify the exact release commit and branch. Review [third-party notices](THIRD_PARTY_NOTICES.md) for the intended distribution format.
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

## License and source availability

First-party software is licensed under [AGPL-3.0-only](LICENSE). Follow the [distribution and hosted deployment instructions](LICENSING.md) and verify the About page points to the source of the running version before releasing a modified deployment.

## Deployment verification

The local Windows launcher uses the existing Node web app and background services. A lightweight signed launcher could
bundle Node and manage startup, upgrades, and the browser URL. Tauri adds WebView and a Node sidecar; Electron bundles a
browser runtime. Keep the Node installation path for the preview. Signed installers, macOS launch verification, and
desktop updates are separate release gates.

- **Container.** From a disposable checkout, build `docker build -t sembrel-preview .`. Start a disposable local-mode
  instance with `docker run --rm -p 127.0.0.1:3030:3000 sembrel-preview`. Check `/api/health` and `/about`.
  For hosted validation, configure a separate App and persistent test volume as described in the
  [deployment guide](docs/operator-guide.md#deploy-a-public-beta). Check the worker heartbeat, health, and restart persistence.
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
