import assert from "node:assert/strict";
import test from "node:test";
import { distinctSources, LatestRequest, matchesInvestigation, samePublishedRevision, sourceExcerptKey } from "../app/understanding-requests.ts";

const published = { generation: 7, sourceRevision: "sha256:published-a" };
const expected = { ...published, workspace: "repository-a", query: "How does cancellation work?" };
const response = { ...published, investigation: expected };

test("investigation identity requires the exact submitted question, repository and published revision", () => {
  assert.equal(matchesInvestigation(response, expected), true);
  for (const mismatch of [
    { workspace: "repository-b" },
    { query: "How does submission work?" },
    { generation: 8 },
    { sourceRevision: "sha256:published-b" },
  ]) {
    assert.equal(matchesInvestigation(response, { ...expected, ...mismatch }), false);
    assert.equal(matchesInvestigation({ ...response, investigation: { ...expected, ...mismatch } }, expected), false);
  }
  assert.equal(matchesInvestigation({ ...response, generation: 8 }, expected), false);
  assert.equal(matchesInvestigation({ ...published }, expected), false);
  assert.equal(samePublishedRevision({ generation: null }, { generation: null }), false);
  assert.equal(samePublishedRevision({ generation: 7 }, { generation: 7 }), false);
  assert.equal(samePublishedRevision({ generation: 7, sourceRevision: "" }, { generation: 7, sourceRevision: "" }), false);
});

test("a late response and its cleanup cannot replace or clear a newer request", async () => {
  const requests = new LatestRequest();
  let resolveFirst!: () => void;
  let resolveSecond!: () => void;
  const firstResponse = new Promise<void>(resolve => { resolveFirst = resolve; });
  const secondResponse = new Promise<void>(resolve => { resolveSecond = resolve; });
  let answer = "";
  let busy = false;
  const load = async (label: string, response: Promise<void>) => {
    const controller = requests.begin();
    busy = true;
    await response; // Models a transport that completes even after abort was requested.
    if (requests.owns(controller)) answer = label;
    if (requests.finish(controller)) busy = false;
  };
  const first = load("submission", firstResponse);
  const second = load("cancellation", secondResponse);
  resolveFirst();
  await first;
  assert.equal(answer, "");
  assert.equal(busy, true);
  resolveSecond();
  await second;
  assert.equal(answer, "cancellation");
  assert.equal(busy, false);
});

test("navigation or a publication change revokes in-flight success and error ownership", () => {
  const requests = new LatestRequest();
  const controller = requests.begin();
  requests.cancel();
  assert.equal(controller.signal.aborted, true);
  assert.equal(requests.owns(controller), false);
  assert.equal(requests.finish(controller), false);
  const replacement = requests.begin();
  assert.equal(requests.owns(controller), false);
  assert.equal(requests.owns(replacement), true);
  assert.equal(requests.finish(replacement), true);
  assert.equal(requests.finish(replacement), false);
});

test("source excerpts cannot reuse text from another repository, path, blob or line", () => {
  const source = { path: "src/request.ts", line: 23, blob: "blob-a" };
  const key = sourceExcerptKey("repository-a", source);
  assert.equal(sourceExcerptKey("repository-a", { ...source }), key);
  for (const other of [
    sourceExcerptKey("repository-b", source),
    sourceExcerptKey("repository-a", { ...source, path: "src/cancel.ts" }),
    sourceExcerptKey("repository-a", { ...source, blob: "blob-b" }),
    sourceExcerptKey("repository-a", { ...source, line: 24 }),
  ]) assert.notEqual(other, key);
});

test("an evidence list shows each source coordinate once and keeps distinct blobs and lines", () => {
  const guard = { path: "core/a.ts", line: 14, blob: "b1" };
  const sources = [guard, { ...guard }, { ...guard, line: 15 }, { ...guard, blob: "b2" }, { path: "core/b.ts", line: 14, blob: "b1" }];
  assert.deepEqual(distinctSources(sources), [guard, sources[2], sources[3], sources[4]]);
  assert.deepEqual(distinctSources([]), []);
});
