/**
 * Queues labelled synthetic repository proposals in a scratch database, for exercising Change review:
 *   SEMBREL_DB=/tmp/scratch.sqlite node eval/review-fixture.ts <repository ID> [count]
 * Never point SEMBREL_DB at a database you care about. Each proposal's summary starts with "Synthetic review fixture".
 */
import { setting } from "../core/env.ts";
import { withStore } from "../core/store.ts";

const [workspace, requested = "4"] = process.argv.slice(2);
const count = Number(requested);
if (!workspace || !Number.isInteger(count) || count < 1 || count > 50) throw new Error("Usage: node eval/review-fixture.ts <repository ID> [count 1–50]");
if (!setting("DB")) throw new Error("Set SEMBREL_DB to a scratch database; this script never writes to the default database.");

withStore(store => store.transaction(() => {
  const entities = store.entities(workspace).filter(entity => !entity.archivedAt && entity.kind !== "decision").slice(0, count);
  if (entities.length < count) throw new Error(`The repository has only ${entities.length} eligible concepts.`);
  for (const [index, entity] of entities.entries()) {
    const proposal = store.queue(workspace, entity, "repository", `Synthetic review fixture ${index + 1}: observed behavior changed`,
      { observed: `${entity.observed ?? ""}\nSynthetic review fixture ${index + 1}.`.trim(), sources: entity.sources });
    console.log(`${proposal.id}  ${entity.name}`);
  }
}));
