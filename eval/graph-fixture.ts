/**
 * Synthetic repository graphs for scale testing. These are stress fixtures, not real repositories: every name they
 * produce is generated, and every workspace seeded from them is labelled "Synthetic". The shape follows what Sembrel
 * extracts from real Next.js applications (measured on a 550-entity production app): about 36% features (pages and
 * route handlers) and 64% systems (modules, tests, data models), about 1.1 import links per entity, imports that
 * mostly stay inside their product area, a heavily shared core, and a few percent of files with no imports at all.
 */
import { createHash } from "node:crypto";
import type { Entity, Relationship } from "../core/model.ts";

const areaNames = ["accounts", "billing", "catalog", "community", "messaging", "search", "reports", "admin", "media",
  "scheduling", "inventory", "notifications", "analytics", "onboarding", "support", "integrations", "orders", "profiles",
  "teams", "payments", "content", "moderation", "events", "rewards", "settings", "shipping", "reviews", "audit"];
const subNames = ["list", "detail", "editor", "import", "export", "history", "rules", "sync", "preview", "access", "queue", "summary"];
const moduleNames = ["service", "repository", "schema", "client", "policy", "mapper", "cache", "validators", "events", "format", "hooks", "store"];
const coreNames = ["db", "http", "auth", "log", "config", "errors", "cache", "queue", "mail", "storage", "flags", "metrics"];
const methods = ["GET", "POST", "PATCH", "DELETE"];

/** Deterministic PRNG (mulberry32), so a fixture of a given size and seed is identical on every run. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GraphFixture { entities: Entity[]; relationships: Relationship[]; areas: string[] }

/** Uneven cards and directories, plus reciprocal and cross-level links. Every record is generated. */
export function geometryGraph(): GraphFixture {
  const template = syntheticGraph(20).entities[0];
  const entities: Entity[] = [];
  const relationships: Relationship[] = [];
  const entity = (name: string, path: string, parentId: string | null = null, authored = false) => {
    const id = createHash("sha256").update(`geometry:${path}`).digest("hex").slice(0, 24);
    const value: Entity = { ...template, id, name, kind: "system", parentId, extracted: !authored, observed: "",
      sources: authored ? [] : [{ ...template.sources[0], path }] };
    entities.push(value);
    return value;
  };
  const edge = (from: Entity, to: Entity, origin: Relationship["origin"] = "observed") =>
    relationships.push({ from: from.id, to: to.id, label: "imports", origin });
  entity("Pulse", "src/pulse/status.ts");
  const relay = entity("Relay", "relay", null, true);
  const sender = entity("Sender", "src/relay/sender.ts", relay.id);
  const studio = entity("Studio", "studio", null, true);
  const session = entity("Session", "src/studio/session.ts", studio.id);
  const trail = entity("Trail", "src/studio/trail.ts", studio.id);
  edge(sender, relay);
  edge(relay, sender, "manual");
  edge(session, trail);
  edge(trail, studio);
  const dense = Array.from({ length: 320 }, (_, index) =>
    entity(`Module ${String(index + 1).padStart(3, "0")}`, `src/atlas/shard-${Math.floor(index / 80)}/module-${index}.ts`));
  dense.forEach((member, index) => { if (index % 5 > 0) edge(member, dense[index - 1]); });
  edge(sender, dense[0]);
  edge(dense[1], sender);
  edge(trail, dense[2]);
  for (const [directory, count] of [["one", 1], ["pair", 2], ["trio", 3]] as const) {
    for (let index = 1; index <= count; index++) entity(`${directory} ${index}`, `src/atlas/${directory}/entry-${index}.ts`);
  }
  return { entities, relationships, areas: ["Pulse", "Relay", "Studio", "Atlas"] };
}

export function syntheticGraph(size: number, seed = 7): GraphFixture {
  const next = random(seed * 7919 + size);
  const pick = <T,>(items: T[]) => items[Math.floor(next() * items.length)];
  const areaCount = Math.max(3, Math.min(areaNames.length, Math.round(Math.sqrt(size) / 3.6)));
  const areas = Array.from({ length: areaCount }, (_, index) => areaNames[index]);
  const id = (key: string) => createHash("sha256").update(`synthetic:${size}:${seed}:${key}`).digest("hex").slice(0, 24);
  const entities: Entity[] = [];
  const byArea = new Map<string, { modules: Entity[]; features: Entity[] }>(areas.map(area => [area, { modules: [], features: [] }]));
  const core: Entity[] = [];
  const used = new Set<string>();
  const add = (key: string, kind: Entity["kind"], name: string, path: string, observed: string) => {
    if (used.has(key)) return undefined;
    used.add(key);
    const entity: Entity = { id: id(key), kind, name, description: "", expected: "", observed, verification: "inferred", parentId: null,
      sources: [{ path, line: 1 + Math.floor(next() * 40), blob: id(`blob:${key}`).padEnd(40, "0"), commit: "0".repeat(40) }],
      version: 1, updatedAt: "2026-01-01T00:00:00.000Z", category: null, extracted: true };
    entities.push(entity);
    return entity;
  };

  const coreCount = Math.max(3, Math.round(size * 0.02));
  for (let i = 0; i < coreCount; i++) {
    const name = `${coreNames[i % coreNames.length]}${i >= coreNames.length ? `-${Math.floor(i / coreNames.length) + 1}` : ""}`;
    const entity = add(`module:lib/core/${name}.ts`, "system", name, `lib/core/${name}.ts`, `Exports ${name} helpers.`);
    if (entity) core.push(entity);
  }
  // Areas differ in size the way product areas do: a few large ones, many small ones.
  const weights = areas.map((_, index) => 1 / (1 + index * 0.35));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const variants = size > 50_000 ? Math.ceil(size / 50_000) * 18 : 6;
  let attempts = 0;
  while (entities.length < size && attempts++ < size * 20) {
    let roll = next() * total, area = areas[0];
    for (let index = 0; index < areas.length; index++) { roll -= weights[index]; if (roll <= 0) { area = areas[index]; break; } }
    const sub = pick(subNames), group = byArea.get(area)!;
    const variant = Math.floor(next() * variants);
    const kindRoll = next();
    if (kindRoll < 0.12) {
      const route = `/${area}/${sub}${variant ? `/${variant}` : ""}`;
      const entity = add(`page:app${route}/page.tsx`, "feature", route, `app${route}/page.tsx`, `App Router page at ${route}.`);
      if (entity) group.features.push(entity);
    } else if (kindRoll < 0.36) {
      const method = pick(methods), route = `/api/${area}/${sub}${variant ? `/${variant}` : ""}`;
      const entity = add(`api:app${route}/route.ts:${method}`, "feature", `${method} ${route}`, `app${route}/route.ts`, `Exports a ${method} handler for ${route}.`);
      if (entity) group.features.push(entity);
    } else if (kindRoll < 0.48) {
      const name = `${pick(moduleNames)}${variant ? variant : ""}`;
      add(`test:tests/${area}/${sub}-${name}.test.ts`, "system", `${sub}-${name}.test.ts tests`, `tests/${area}/${sub}-${name}.test.ts`, "File declares a test or test suite.");
    } else if (kindRoll < 0.51) {
      const name = `${area[0].toUpperCase()}${area.slice(1)}${sub[0].toUpperCase()}${sub.slice(1)}${variant || ""}`;
      add(`data:prisma/schema.prisma:${name}`, "system", name, "prisma/schema.prisma", "Prisma model declaration.");
    } else {
      const name = `${pick(moduleNames)}${variant > 3 ? variant : ""}`;
      const entity = add(`module:lib/${area}/${sub}/${name}.ts`, "system", name, `lib/${area}/${sub}/${name}.ts`, `Exports ${area} ${sub} ${name}.`);
      if (entity) group.modules.push(entity);
    }
  }

  const relationships: Relationship[] = [];
  const seen = new Set<string>();
  const link = (from: Entity | undefined, to: Entity | undefined, label = "imports") => {
    if (!from || !to || from.id === to.id || seen.has(`${from.id}>${to.id}`)) return;
    seen.add(`${from.id}>${to.id}`);
    relationships.push({ from: from.id, to: to.id, label, origin: "observed" });
  };
  const areaOf = (entity: Entity) => entity.sources[0].path.split("/").find(part => byArea.has(part));
  const directory = (entity: Entity) => entity.sources[0].path.split("/").slice(0, -1).join("/");
  const modulesByDirectory = new Map<string, Entity[]>();
  for (const group of byArea.values()) for (const entity of group.modules) {
    const path = directory(entity), siblings = modulesByDirectory.get(path) ?? [];
    if (!modulesByDirectory.has(path)) modulesByDirectory.set(path, siblings);
    siblings.push(entity);
  }
  const coreEntities = new Set(core);
  for (const entity of entities) {
    if (next() < 0.06) continue; // isolated: no imports in either direction from this side
    const area = areaOf(entity), group = area ? byArea.get(area)! : undefined;
    const local = group?.modules ?? [];
    const sameDir = modulesByDirectory.get(directory(entity)) ?? [];
    const target = () => {
      const roll = next();
      if (roll < 0.45 && sameDir.length) return pick(sameDir);
      if (roll < 0.8 && local.length) return pick(local);
      if (roll < 0.95) return pick(core);
      const other = byArea.get(pick(areas))!.modules;
      return other.length ? pick(other) : pick(core);
    };
    const count = entity.kind === "feature" ? 1 + Math.floor(next() * 2.4) : entity.name.endsWith(" tests") ? 1 + Math.floor(next() * 1.6)
      : coreEntities.has(entity) ? Math.floor(next() * 1.4) : Math.floor(next() * 1.8);
    for (let i = 0; i < count; i++) link(entity, coreEntities.has(entity) ? pick(core) : target(), entity.name.endsWith(" tests") ? "tests (imports)" : "imports");
  }
  return { entities, relationships, areas };
}
