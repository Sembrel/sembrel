# Checkpoint 5 artifacts

The research report is [docs/epistemic-reasoning.md](../../../docs/epistemic-reasoning.md). The recorded measurements
are in [EVALUATION.md](../../../EVALUATION.md#phase-iii--epistemic-claims-checkpoint-5).

| File | What it is |
|---|---|
| `preregistration.json` | Hashes of the `claims-1` sources and labels. Recorded before any Checkpoint 5 analyzer code existed. |
| `case-validation.json` | Structural validation of the frozen cases, from `eval/validate-claim-cases.ts`. It compiles the cases only and analyses nothing. |
| `implementation-freeze.json` | Hashes of the analyzer and harness immediately before the single run. Includes the two harness interpretations the manifest does not cover. Self-attested. |
| `claims-1-results.jsonl`, `claims-1.err` | **Original experimental result.** The only run of the frozen set. |
| `claims-1-regression-1.jsonl` | **Subsequent regression result**, after the post-freeze necessity correction. This is not a fresh evaluation. |
| `dev-results.jsonl` | Development fixtures. Tuned during development; not evidence. |
| `diagnostic-results.jsonl` | `ir-transfer-1` rerun as a diagnostic and regression set, against the adjudicated Checkpoint 4 labels (AI-assisted, not human). |
| `claims-1-review-packet.md`, `claims-1-review-form.csv` | Blind packet for human expert review. Uses neutral case numbers and contains no labels or outputs. |
| `claims-1-review-key.json` | Maps packet numbers to case ids. **Do not give it to reviewers.** |

The `claims-1` labels were written by the implementer. They have not been reviewed by a human expert.

## External expert review

Send a reviewer only `claims-1-review-packet.md` and `claims-1-review-form.csv`.

- The labels (`eval/cognition-claims-1.json`), the results and `claims-1-review-key.json` are in this repository. Ask
  reviewers not to consult it, the report or EVALUATION.md before they return the form.
- The packet is self-contained: each case gives its propositions, assumptions and source. Nothing needs to be run.
- Record each returned form unchanged under `review/`, with the reviewer's stated expertise and the date. Compare it
  with the frozen labels before any adjudication.
- Keep three things separate: the frozen labels, the reviewers' answers and any adjudicated labels. Never overwrite
  the frozen labels or `claims-1-results.jsonl`. Rescore with a new file, as Checkpoint 4's reconciliation did.

The original frozen run's necessity judgment for c14 ("not necessary") was wrong. It is kept unchanged in
`claims-1-results.jsonl` as part of the historical record.

## Changes after the freeze

Run against the freeze, only `core/claims.ts` differs. It changed twice:

1. **Necessity correction.** A call that never tested a condition was counted as a violating call, which produced the
   c14 disagreement. "Not necessary" now requires a certified, discharged call that explicitly carries the negated
   literal. Verdicts are unchanged; see `claims-1-regression-1.jsonl`.
2. **Citation text.** The `principles` citations were edited so that only verified DOIs are kept. This is data only
   and does not affect results.

## Reproduction

These commands need the pinned `hermesc` and the ECMA-262 HTML used in Checkpoint 4 (see
[../checkpoint-4/README.md](../checkpoint-4/README.md)). Nothing is executed apart from compile-only `hermesc`.

```sh
node eval/validate-claim-cases.ts --hermes <hermesc>
node eval/cognition-claims.ts --hermes <hermesc> --spec <spec.html> --set frozen
node eval/cognition-claims.ts --hermes <hermesc> --spec <spec.html> --set dev
node eval/cognition-claims.ts --hermes <hermesc> --spec <spec.html> --set diagnostic --holdout <ir-transfer-1 sources>
node --test tests/claims.test.ts
```

`--set frozen` refuses to run if the case sources or labels differ from `preregistration.json`.
