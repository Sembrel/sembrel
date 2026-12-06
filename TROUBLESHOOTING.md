# Installation and troubleshooting

The preview uses a Node.js 24 CLI, a loopback web app, and local background services. On Windows use `npm.cmd` if your
PowerShell policy blocks npm scripts. On macOS or Linux use `npm`. The absolute path input works without a native picker.
The production preview was exercised on Windows. CI is configured to exercise automated checks on Windows and Linux.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run sembrel -- key
npm.cmd run local -- --production
```

Open `http://127.0.0.1:3000`, unlock with the printed key, and choose **Open a local project**. Choose a folder for live
indexing, a Git checkout and ref for commit-backed evidence, or a ZIP for an immutable snapshot. Preview scope before
indexing. The structural atlas opens as soon as publication finishes. Optional local embeddings can run afterward.

| Symptom | Recovery |
| --- | --- |
| Install fails or reports an unsupported runtime | Check `node --version` and install Node.js 24. Run `npm ci` from the checkout. Git is required for commit-backed indexing. |
| Port already in use | Run `npm run local -- --production --port 3030` and open `http://127.0.0.1:3030`. |
| Startup cannot read the database | Check location permissions and free space. Use `npm run doctor` to inspect the chosen database. For a pre-rebrand installation, see [MIGRATION.md](MIGRATION.md). |
| Folder unavailable or indexing budget exceeded | Enter a readable absolute path. Reduce scope, add exclusions in `.sembrelignore`, or adjust the index budget in Settings. |
| Model or optional runtime missing | Structural retrieval still works. Open **Settings → Local semantic retrieval** to choose a model and approve its download. |
| Graph Behavior or Impact says analysis is incomplete | Both read intrinsic code intelligence. Wait for the repository's analysis to finish, then reopen the perspective. Systems and Dependencies work without it. |
| Graph is slow to show its first scope after a restart | The first request after a server start builds the repository's grouping and scope model: about 2 s at 10,000 concepts and 4.5 s at 100,000. Later scopes and visits use the cached model. |
| MCP entry is configured but the client has never connected | Review trust and enablement in the client, then start a new session in the same project. Run **Test connection** to check the launcher. Use **Repair** to preview path changes or **Roll back** to restore the previous managed entry. |

For GitHub App setup and container smoke tests, see [RELEASE.md](RELEASE.md).
