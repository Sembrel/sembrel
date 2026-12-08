import { createHash } from "node:crypto";
import type { Location } from "../core/conceptual-facts.ts";

export interface Atom { relation: string; roles: string[] }
export interface Observation extends Atom { evidence: Location[] }
export interface Sample { id: string; blob: string; observations: Observation[] }
export interface Definition { id: string; atoms: Atom[]; support: { id: string; blob: string; evidence: Location[] }[] }

export const algorithm = "connected-typed-fragments-1";
const minAtoms = 3, maxAtoms = 7, maxRows = 18, maxWork = 65_536;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const sortOf = (role: string) => role.slice(0, role.indexOf(":"));
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const keyOf = (row: Atom) => JSON.stringify([row.relation, row.roles]);

/** Exact alpha-normalization across tied predicates. Source IDs and literal spellings are erased. */
function canonical(rows: Atom[], alternatives = maxWork): Atom[] | undefined {
  const groups = [...new Set(rows.map(row => row.relation))].sort(order);
  const ordered = groups.map(label => rows.filter(row => row.relation === label));
  let best: Atom[] = [], key: string | undefined;
  function visit(group: number, queue: Atom[], sequence: Atom[]) {
    if (--alternatives < 0) return;
    if (!queue.length) {
      if (group + 1 < ordered.length) visit(group + 1, ordered[group + 1], sequence);
      else {
        const roles = new Map<string, string>();
        const counts = new Map<string, number>();
        const result = sequence.map(row => ({ relation: row.relation, roles: row.roles.map(role => {
          if (!roles.has(role)) {
            const sort = sortOf(role), next = counts.get(sort) ?? 0;
            counts.set(sort, next + 1);
            roles.set(role, `${sort}:${next}`);
          }
          return roles.get(role)!;
        }) }));
        const encoded = JSON.stringify(result);
        if (key === undefined || encoded < key) { best = result; key = encoded; }
      }
      return;
    }
    for (const [i, row] of queue.entries()) visit(group, queue.filter((_, j) => i !== j), [...sequence, row]);
  }
  if (rows.length) visit(0, ordered[0], []);
  return alternatives < 0 ? undefined : best;
}

function connected(rows: Atom[]) {
  const pending = new Set(rows.slice(1));
  const roles = new Set(rows[0].roles);
  let remaining = -1;
  while (pending.size !== remaining) {
    remaining = pending.size;
    for (const row of pending) if (row.roles.some(role => roles.has(role))) {
      pending.delete(row);
      row.roles.forEach(role => roles.add(role));
    }
  }
  const occurrences = rows.flatMap(row => [...new Set(row.roles)].filter(role => sortOf(role) !== "path"));
  return !pending.size && occurrences.length > new Set(occurrences).size;
}

function* fragments(observations: Observation[], next = 0, selected: Observation[] = []): Generator<Observation[]> {
  if (selected.length >= minAtoms && connected(selected)) yield selected;
  if (selected.length === maxAtoms) return;
  for (let i = next; i < observations.length; i++) yield* fragments(observations, i + 1, [...selected, observations[i]]);
}

const uniqueEvidence = (rows: Observation[]) => [...new Map(rows.flatMap(row => row.evidence)
  .map(location => [JSON.stringify(location), location])).values()];

/** Ordered, typed, injective symbolic matching. Distinct symbols do not imply runtime disequality. */
export function witness(pattern: Atom[], observations: Observation[]): Observation[] | undefined {
  if (pattern.length > maxAtoms || observations.length > maxRows) return;
  let work = maxWork;
  function seek(index: number, map: Map<string, string>, used: Set<string>, matched: Observation[]): Observation[] | undefined {
    if (--work < 0) return;
    if (index === pattern.length) return matched;
    const expected = pattern[index];
    for (const available of observations) {
      if (available.relation !== expected.relation || available.roles.length !== expected.roles.length || matched.includes(available)) continue;
      const next = new Map(map), taken = new Set(used);
      if (!expected.roles.every((role, i) => {
        const found = available.roles[i];
        if (next.has(role)) return next.get(role) === found;
        if (sortOf(role) !== sortOf(found) || taken.has(found)) return false;
        next.set(role, found);
        taken.add(found);
        return true;
      })) continue;
      const result = seek(index + 1, next, taken, [...matched, available]);
      if (result) return result;
    }
  }
  return seek(0, new Map(), new Set(), []);
}

export function classify(definition: Definition, sample: Sample) {
  const found = witness(definition.atoms, sample.observations);
  if (!found) return { status: "unresolved" as const, reason: "No complete matching witness in the bounded summary." };
  if (found.some(row => !row.evidence.length || row.evidence.some(site => !site.blob)))
    return { status: "unresolved" as const, reason: "The matched facts lack complete source attribution." };
  return { status: "conditional" as const, evidence: uniqueEvidence(found) };
}

export function mine(samples: readonly Sample[]) {
  if (samples.length > 16 || samples.some(sample => sample.observations.length > maxRows)) throw new Error("Discovery input exceeds the frozen research budget.");
  const candidates = new Map<string, Definition>();
  for (const sample of samples) {
    const rows = [...new Map(sample.observations.map(row => [keyOf(row), row])).values()];
    for (const selected of fragments(rows)) {
      const atoms = canonical(selected);
      if (!atoms) throw new Error("Canonicalization budget reached.");
      const key = JSON.stringify(atoms);
      const definition = candidates.get(key) ?? { id: hash(key).slice(0, 20), atoms, support: [] };
      if (!definition.support.some(item => item.blob === sample.blob)) definition.support.push({ id: sample.id, blob: sample.blob, evidence: uniqueEvidence(selected) });
      candidates.set(key, definition);
    }
  }
  const frequent = [...candidates.values()].filter(definition => definition.support.length >= 2).sort((a, b) =>
    b.atoms.length - a.atoms.length || b.support.length - a.support.length || order(a.id, b.id));
  const used = new Set<string>();
  const definitions: Definition[] = [];
  for (const definition of frequent) {
    if (definition.support.some(support => used.has(support.id))) continue;
    definitions.push(definition);
    definition.support.forEach(support => used.add(support.id));
  }
  const hierarchy = definitions.flatMap(specific => {
    const general = frequent.find(candidate => candidate.atoms.length < specific.atoms.length &&
      witness(candidate.atoms, specific.atoms.map(atom => ({ ...atom, evidence: [] }))));
    return general ? [{ specific: specific.id, general }] : [];
  });
  return { definitions, hierarchy, candidateCount: candidates.size, frequentCount: frequent.length };
}

/** Revalidates observations without treating disappearance of a witness as a refutation. */
export function checkSupports(definition: Definition, current: ReadonlyMap<string, string>) {
  const surviving = definition.support.filter(item => current.get(item.id) === item.blob);
  return { status: surviving.length >= 2 ? "supported" as const : "tentative" as const,
    present: surviving.map(item => item.id), stale: definition.support.filter(item => !surviving.includes(item)).map(item => item.id) };
}

export function wholeStructure(observations: Observation[]) {
  return observations.length <= maxRows ? canonical(observations) : undefined;
}

export function closedUnary(samples: readonly Sample[]) {
  const labels = samples.map(sample => new Set(sample.observations.map(row => row.relation)));
  const found = new Map<string, { terms: string[]; support: string[] }>();
  for (let mask = 1; mask < 2 ** samples.length; mask++) {
    const selected = labels.filter((_, i) => mask & (1 << i));
    if (selected.length < 2) continue;
    const terms = [...selected[0]].filter(term => selected.every(set => set.has(term))).sort(order);
    if (terms.length >= minAtoms) found.set(JSON.stringify(terms), { terms,
      support: samples.filter((_, i) => terms.every(term => labels[i].has(term))).map(sample => sample.id) });
  }
  return [...found.values()].sort((a, b) => b.terms.length - a.terms.length);
}
