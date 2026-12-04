/**
 * Seeds a labelled synthetic workspace for graph scale testing:
 *   SEMBREL_DB=/tmp/scale.sqlite node eval/graph-seed.ts 2000 [seed]
 * Never point SEMBREL_DB at a database you care about; the workspace is named "Synthetic · N entities" so it cannot be
 * mistaken for a real repository.
 */
import { setting } from "../core/env.ts";
import { createWorkspace } from "../core/service.ts";
import { withStore } from "../core/store.ts";
import { geometryGraph, syntheticGraph } from "./graph-fixture.ts";

const geometry = process.argv[2] === "geometry";
const size = Number(process.argv[2]);
const seed = Number(process.argv[3] ?? 7);
if (!geometry && (!Number.isInteger(size) || size < 10 || size > 250_000)) throw new Error("Usage: node eval/graph-seed.ts <entities 10–250000|geometry> [seed]");
if (!setting("DB")) throw new Error("Set SEMBREL_DB to a scratch database; this script never writes to the default database.");

const fixture = geometry ? geometryGraph() : syntheticGraph(size, seed);
if (!geometry && fixture.entities.length !== size) throw new Error(`The graph fixture generated ${fixture.entities.length} of ${size} requested entities.`);
withStore(store => store.transaction(() => {
  const workspace = createWorkspace(store, geometry ? "Synthetic · Geometry" : `Synthetic · ${size.toLocaleString("en-US")} entities`, null, false, "local");
  for (const entity of fixture.entities) {
    store.writeEntity(workspace.id, entity, "Synthetic graph fixture", entity.extracted ? `synthetic:${entity.id}` : undefined);
  }
  for (const edge of fixture.relationships) store.run("INSERT INTO relationships VALUES (?,?,?,?,?)", workspace.id, edge.from, edge.to, edge.label, edge.origin);
  store.run("UPDATE workspaces SET commit_id=?, synced_at=? WHERE id=?", "0".repeat(40), new Date().toISOString(), workspace.id);
  console.log(`${workspace.id}  ${fixture.entities.length} entities, ${fixture.relationships.length} relationships, ${fixture.areas.length} areas`);
}));
