import { writeFileSync } from "node:fs";
import { coldWorkspace } from "./cold-start.ts";
import { accuracyFiles, accuracyCases } from "./accuracy-cases.ts";
import { answerSurface, validateAuditResponse } from "./audit-metrics.ts";

const p = coldWorkspace(accuracyFiles);
try {
  const results = accuracyCases.map(item => {
    const started = performance.now(), response = p.ask({ operation: "investigate", query: item.query });
    const answer = response.answer as { status: string };
    const text = JSON.stringify(answerSurface(response));
    const obligations = item.obligations.map(alternatives => ({ alternatives, passed: alternatives.some(term => text.includes(term)) }));
    const forbidden = (item.forbidden ?? []).filter(term => text.includes(term));
    const provenance = validateAuditResponse(p.store, p.workspace, item.query, response);
    return { ...item, obligations, forbidden, passed: obligations.every(item => item.passed) && !forbidden.length &&
      (!item.abstain || answer?.status === "insufficient") && !provenance.issues.length,
      ms: Math.round((performance.now() - started) * 10) / 10, provenance, response };
  });
  const report = { protocol: "callable-accuracy-1", labels: "Agent-authored source obligations frozen before implementation; not independent human comprehension scores.",
    splits: ["development", "validation"].map(split => ({ split, passed: results.filter(item => item.split === split && item.passed).length,
      total: results.filter(item => item.split === split).length })), results };
  const out = process.argv.find(arg => arg.startsWith("--out="))?.slice(6);
  if (out) writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, results: results.map(item => Object.fromEntries(Object.entries(item).filter(([key]) => key !== "response"))) }, null, 2));
} finally { p.dispose(); }
