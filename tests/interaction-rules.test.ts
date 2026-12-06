import assert from "node:assert/strict";
import test from "node:test";
import { describeFailure, samePage, trackedDestination } from "../app/interaction-rules.ts";

const here = "http://127.0.0.1:3000/?w=repo&v=overview&id=a";
const plain = { button: 0 };

test("in-app links navigate through the shell from anywhere in a view", () => {
  assert.equal(trackedDestination({ href: "/?w=repo&v=overview&id=b" }, plain, here), "/?w=repo&v=overview&id=b");
  assert.equal(trackedDestination({ href: "/?w=repo&v=graph&id=a" }, plain, here), "/?w=repo&v=graph&id=a");
  assert.equal(trackedDestination({ href: "http://127.0.0.1:3000/?w=other" }, plain, here), "/?w=other");
  assert.equal(trackedDestination({ href: "/docs#github" }, plain, here), "/docs#github");
  assert.equal(trackedDestination({ href: "/?w=repo&v=coverage#gaps" }, plain, here), "/?w=repo&v=coverage#gaps");
});

test("modified clicks, new-tab links, downloads and other origins stay native", () => {
  for (const modifier of ["metaKey", "ctrlKey", "shiftKey", "altKey"] as const) {
    assert.equal(trackedDestination({ href: "/?w=repo&v=graph" }, { button: 0, [modifier]: true }, here), null, modifier);
  }
  assert.equal(trackedDestination({ href: "/?w=repo&v=graph" }, { button: 1 }, here), null);
  assert.equal(trackedDestination({ href: "/?w=repo&v=graph" }, { button: 0, defaultPrevented: true }, here), null);
  assert.equal(trackedDestination({ href: "/?w=repo&v=graph", target: "_blank" }, plain, here), null);
  assert.equal(trackedDestination({ href: "/?w=repo&v=graph", target: "_self" }, plain, here), "/?w=repo&v=graph");
  assert.equal(trackedDestination({ href: "/api/export?repository=repo", download: true }, plain, here), null);
  assert.equal(trackedDestination({ href: "/api/export?repository=repo" }, plain, here), null);
  assert.equal(trackedDestination({ href: "/brand/mark.svg" }, plain, here), null);
  assert.equal(trackedDestination({ href: "https://github.com/sembrel/sembrel" }, plain, here), null);
  assert.equal(trackedDestination({ href: "mailto:someone@example.com" }, plain, here), null);
});

test("hash changes and the page already shown do not claim a navigation", () => {
  assert.equal(trackedDestination({ href: "#relationships" }, plain, here), null);
  assert.equal(trackedDestination({ href: "/?w=repo&v=overview&id=a#relationships" }, plain, here), null);
  assert.equal(trackedDestination({ href: here }, plain, here), null);
  assert.equal(samePage("/?w=a#x", "/?w=a#y"), true);
  assert.equal(samePage("/?w=a", "/?w=b"), false);
});

test("failures offer retry only when repeating the request can succeed", () => {
  const failure = (status: number) => Object.assign(new Error("Failed."), { status });
  assert.deepEqual(describeFailure(failure(0)), { message: "Failed.", retry: true, refresh: false });
  assert.deepEqual(describeFailure(failure(503)), { message: "Failed.", retry: true, refresh: false });
  assert.deepEqual(describeFailure(failure(429)), { message: "Failed.", retry: true, refresh: false });
  // A revision conflict or stale evidence fails the same way again: refresh to see the current state.
  assert.deepEqual(describeFailure(failure(400)), { message: "Failed.", retry: false, refresh: true });
  assert.deepEqual(describeFailure(failure(409)), { message: "Failed.", retry: false, refresh: true });
  assert.deepEqual(describeFailure(failure(403)), { message: "Failed.", retry: false, refresh: false });
  assert.equal(describeFailure("odd").message, "The action could not be completed.");
});
