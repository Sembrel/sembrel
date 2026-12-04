# Upgrade from Sema to Sembrel

Sembrel (SEM-brel) is the new product name. The CLI is `sembrel`, and new MCP configurations use `sembrel` or
`sembrel-vscode`. Upgrade in the existing checkout and restart the web process, worker, and local services together.

## Keep your data

1. Record the database path with `npm run sema -- doctor`. Back it up with
   `npm run sema -- backup PATH_TO_NEW_BACKUP.sqlite`. Retain the matching `.key` file or configured local key,
   the hosted secret if applicable, and the optional `models/` directory. Keep the keys separate from any shared backup.
2. Stop the services, update the checkout, run `npm ci`, and build with `npm run build`. Keep your
   current `.env.local` or hosted settings.
3. Run `npm run sembrel -- doctor` to confirm the database path and repository count. Restart the services
   and open your projects.

Fresh local installations default to `.sembrel/sembrel.sqlite`. Existing default installations open
`.sema/sema.sqlite` in place. The database, SQLite recovery files, installation key, and model cache stay together.
Existing IDs, indexed snapshots and evidence, authored knowledge, reviews, credentials, preferences, and jobs are
read from that same database. The name change adds no database schema migration. If both default databases exist,
set `SEMBREL_DB` explicitly. If SQLite recovery files exist without the database, restore the matching database before
starting the services.

Keep explicit database paths, including paths outside the checkout. The container keeps the `sema-data` volume and
`/data/sema.sqlite` default, and an explicit `SEMBREL_DB` overrides it. If you move the checkout or database yourself,
stop all services first, take a backup, and update the database and launcher paths in any absolute-path integrations.
Reopen or relocate indexed source folders only if their source paths moved.

## Move commands and agent configuration when ready

`npm run sembrel -- <command>` is available from the checkout. A locally linked installation exposes `sembrel`
on your PATH. The `sema` executable, `npm run sema`, and `bin/sema.js` are compatibility entry points.

Existing MCP client aliases, tool names, endpoints, permissions, and bearer credentials still work. New tokens use
`sembrel_`, and the server reports `sembrel` during MCP initialization. Clients that pin server metadata may need that
name updated. The client configuration alias controls the tool namespace in clients that generate prefixed names.
Update any such references when you choose to change the alias.

- In **Agents**, use **Repair** to preview an update to a managed Claude Code, Codex, OpenCode, Cursor, or VS Code /
  Copilot entry. Approving the preview switches the server key and launcher, retaining the old permissions during
  migration. **Roll back** restores the preceding managed write and refuses to overwrite later edits.
- Start a new session in the coding client. **Test connection** checks the launcher; the client row records a
  separate handshake when a matching client initializes the server.
- Keep manually maintained configurations as they are, or update the alias and launcher in the client yourself.
  Keep any existing token environment variable referenced by that client until you update its configuration.
  The Cursor guidance path `.cursor/rules/sema.mdc` and the instruction markers remain recognizable so reinstalling
  the guidance can update the existing managed text.

The CLI guidance installer previews by default. Repeat the command with `--approve FINGERPRINT` to write its marked
section and back up existing content beside the database.

For a CLI-managed connection, preview first and then pass the returned fingerprint with the same arguments:

```powershell
npm run sembrel -- connect codex --project C:\path\to\project --operation repair
npm run sembrel -- connect codex --project C:\path\to\project --operation repair --approve FINGERPRINT
npm run sembrel -- connect codex --project C:\path\to\project --operation rollback
```

## Settings and ignore rules

Each application setting accepts both prefixes. `SEMBREL_<NAME>` wins when present, including an empty string.
If it is absent, Sembrel reads `SEMA_<NAME>`. The CLI `--db` flag takes precedence over both spellings.
The aliases cover the database, local key and mode, hosted origin and secret, Git and GitHub, proxy options and quotas,
remote MCP, indexing limits and trace settings, model storage and optional providers, logging, and evaluation settings.
See [.env.example](.env.example) for the current variable names.

For folder scans, `.gitignore` and `.semaignore` keep their existing order and negation behavior.
`.sembrelignore` adds an independent set of rules, so a negation there cannot undo a legacy exclusion.
When you are ready to consolidate ignore rules, compare **Preview scope** before removing the legacy file.
Both storage directories remain excluded from indexing.

Persistent export format tags, browser sessions and preferences, encrypted credential derivation keys, management
markers, and the container's volume and service-user identifiers retain legacy names for compatibility. Existing
user-authored names and historical benchmark labels remain as recorded.
