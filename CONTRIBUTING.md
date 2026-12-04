# Contributing to Sembrel

Use Node.js 24, npm, and Git to work on a local copy. Read [AGENTS.md](AGENTS.md) and [ARCHITECTURE.md](ARCHITECTURE.md)
before changing the model. Keep verification, observed behavior, and approved intent separate.

Use synthetic repositories and a scratch `SEMBREL_DB`. Reproduce the workflow with `npm run local`. For a cross-cutting
change run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build`. Retrieval changes also need
`npm run eval -- --out REPORT.md`; preserve the existing holdout tasks and report the mode, budget, and model used.
Run `npm run eval:agent -- --check` for the offline agent harness.

Describe the user-facing behavior, verification you ran, and any skipped checks in the pull request. Use only
synthetic or public data in artifacts. Report security issues privately as described in [SECURITY.md](SECURITY.md).
