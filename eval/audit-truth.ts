/** Source-reviewed obligations for a subset of the authored tuning fixtures.
 * These expectations were derived from the fixture bodies, not from output keywords.
 * They supplement the old symbol checks; they are not independent human labels. */
type Contract = { repo: string; anchors: [string, string][]; nodes: string[]; calls?: [string, string][]; forbiddenCalls?: [string, string][]; uncertainty?: RegExp };
const jobs = "src/jobs/jobRunner.ts", storage = "src/storage/transactionalStore.ts", billing = "packages/core/src/billingService.ts";
export const auditTruth: Record<string, Contract> = {
  "flow-13": { repo: "event-plugins", anchors: [[jobs, "return this.runJobWithRetry(jobId, token, controller.signal);"]],
    nodes: ["JobRunner.enqueueJob", "JobRunner.runJobWithRetry"], calls: [["JobRunner.enqueueJob", "JobRunner.runJobWithRetry"]] },
  "flow-14": { repo: "event-plugins", anchors: [[jobs, "controller.abort();"], [jobs, 'this.bus.emit("job.cancelled", { jobId });']],
    nodes: ["JobRunner.cancelJob"], forbiddenCalls: [["JobRunner.cancelJob", "JobRunner.enqueueJob"], ["JobRunner.cancelJob", "JobRunner.runJobWithRetry"]] },
  "fail-04": { repo: "event-plugins", anchors: [[jobs, "await this.backoffDelay(attempt);"], [jobs, "if (attempt >= 2) {"]],
    nodes: ["JobRunner.runJobWithRetry", "JobRunner.backoffDelay"], calls: [["JobRunner.runJobWithRetry", "JobRunner.backoffDelay"]],
    forbiddenCalls: [["CredentialService.verifyToken", "TransactionalStore.saveOrder"]] },
  "fail-05": { repo: "event-plugins", anchors: [[jobs, "recoverFromDisconnect(channelId: string)"], [jobs, "this.cancelJob(jobId);"]],
    nodes: ["JobRunner.recoverFromDisconnect", "JobRunner.cancelJob"], calls: [["JobRunner.recoverFromDisconnect", "JobRunner.cancelJob"]], uncertainty: /condition|counterfactual|not.*proven|not.*establish/i },
  "fail-07": { repo: "event-plugins", anchors: [[storage, "this.rollbackTransaction();"], [storage, "throw err;"]],
    nodes: ["TransactionalStore.saveOrder", "TransactionalStore.rollbackTransaction"], calls: [["TransactionalStore.saveOrder", "TransactionalStore.rollbackTransaction"]],
    forbiddenCalls: [["TransactionalStore.beginTransaction", "TransactionalStore.commitTransaction"]] },
  "fail-08": { repo: "monorepo-app", anchors: [[billing, "return this.handleGatewayTimeout(invoiceId, err);"]],
    nodes: ["BillingService.chargeInvoice", "BillingService.handleGatewayTimeout"], calls: [["BillingService.chargeInvoice", "BillingService.handleGatewayTimeout"]] },
  "fail-09": { repo: "monorepo-app", anchors: [[billing, "return this.chargeInvoice(invoiceId, amount);"]],
    nodes: ["BillingService.retryCharge", "BillingService.chargeInvoice"], calls: [["BillingService.retryCharge", "BillingService.chargeInvoice"]] },
  "life-03": { repo: "event-plugins", anchors: [["src/plugins/pluginHost.ts", 'this.bus.emit("plugin.activated", { id });'], ["src/plugins/pluginHost.ts", 'this.bus.emit("plugin.deactivated", { id });']],
    nodes: ["PluginHost.activatePlugin", "PluginHost.deactivatePlugin"], forbiddenCalls: [["PluginHost.activatePlugin", "PluginHost.deactivatePlugin"]] },
};

/** Passing proves listed declarations/caller edges and uncertainty appear; complete
 * outcomes, source entailment of prose, and useful explanation still need review. */
export function assessAuditTruth(id: string, repo: string, files: Record<string, string> | undefined, response: Record<string, unknown>) {
  const contract = auditTruth[id];
  if (!contract || contract.repo !== repo) return undefined;
  const reasons: string[] = [];
  const anchors = contract.anchors.map(([path, text]) => {
    const content = files?.[path], offset = content?.indexOf(text) ?? -1;
    if (offset < 0) reasons.push(`ground-truth source anchor unavailable: ${path}: ${text}`);
    return { path, line: offset < 0 ? null : content!.slice(0, offset).split("\n").length, text };
  });
  const answer = response.answer as { workflow?: { symbolId: string }[]; edges?: { from: string; to: string; kind: string }[]; gaps?: string[] } | undefined;
  const stages = answer?.workflow ?? [], edges = answer?.edges ?? [];
  const match = (id: string, name: string) => id.endsWith(`#${name}`);
  for (const node of contract.nodes) if (!stages.some(stage => match(stage.symbolId, node))) reasons.push(`missing functional stage ${node}`);
  for (const [from, to] of contract.calls ?? []) if (!edges.some(edge => edge.kind === "calls" && match(edge.from, from) && match(edge.to, to)))
    reasons.push(`missing source-backed caller relationship ${from} -> ${to}`);
  for (const [from, to] of contract.forbiddenCalls ?? []) if (edges.some(edge => edge.kind === "calls" && match(edge.from, from) && match(edge.to, to)))
    reasons.push(`unsupported sibling/order relationship ${from} -> ${to}`);
  if (contract.uncertainty && !answer?.gaps?.some(gap => contract.uncertainty!.test(gap))) reasons.push("requested condition is unproven but the answer does not disclose that gap");
  return { protocol: "source-reviewed-fixture-obligations-1", passed: reasons.length === 0, reasons, anchors,
    labelOrigin: "Agent-reviewed authored tuning fixtures. No holdout labels or independent human review.",
    expectedStages: contract.nodes, expectedCalls: contract.calls ?? [] };
}
