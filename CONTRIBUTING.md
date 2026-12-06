# Contributing to Sembrel

Use Node.js 24, npm, and Git to work on a local copy. Read [AGENTS.md](AGENTS.md) and [ARCHITECTURE.md](ARCHITECTURE.md)
before changing the model. Keep verification, observed behavior, and approved intent separate.

Use synthetic repositories and a scratch `SEMBREL_DB`. Reproduce the workflow with `npm run local`. For a cross-cutting
change run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build`. Retrieval changes also need
`npm run eval -- --out REPORT.md`; preserve the existing holdout tasks and report the mode, budget, and model used.
Run `npm run eval:agent -- --check` for the offline agent harness.
Interaction changes (navigation, pending actions, review errors) also need `npm run eval:ux -- <origin> <repository ID>`
against a production build on a disposable database; queue its review proposals with `eval/review-fixture.ts`.

Describe the user-facing behavior, verification you ran, and any skipped checks in the pull request. Use only
synthetic or public data in artifacts. Report security issues privately as described in [SECURITY.md](SECURITY.md).

## Getting started

Run `npm ci` and `npm run local` from your checkout. Open the loopback URL printed by the launcher and use its access key. Run `npm test` for the automated suite.

Use the GitHub issue templates to report bugs or propose features. Include the Sembrel version, platform, reproducible steps, and expected behavior for bugs. For features, describe the problem and workflow. Submit code through a focused pull request from your fork and link the issue when one exists.

Remove credentials, personal paths, repository identifiers, and private source evidence from reports, screenshots, logs, and fixtures. Follow the private reporting process for vulnerabilities.

## Contribution terms

By submitting a contribution to Sembrel first-party software, you offer it under [AGPL-3.0-only](LICENSE), the same license used by the project. Submit only material you have the right to contribute and retain applicable attribution and third-party notices. Contributors retain their copyright. The project requires no copyright assignment, separate contributor agreement, or sign-off trailer.
