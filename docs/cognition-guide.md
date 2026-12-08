# Inspect a behavioral summary

Wait for the selected repository revision to finish indexing. Use a repository-relative symbol ID such as `cache.ts#find`. If you need the ID, use `sembrel intelligence symbols find` or the MCP `symbols` query.

## CLI

```sh
sembrel intelligence summary 'cache.ts#find' --workspace REPOSITORY_ID --json
sembrel intelligence summary 'cache.ts#find' --workspace REPOSITORY_ID --knowledge ecma262-2025 --json
sembrel intelligence summary 'cache.ts#find' --workspace REPOSITORY_ID --knowledge baseline --json
```

The first command returns the bounded behavioral summary. The other calls add the experimental typed view. The `baseline` pack covers Map, and `ecma262-2025` adds reviewed WeakMap semantics. Use `node bin/sembrel.js` in place of `sembrel` when running directly from a checkout.

## Read-only MCP

Call `inspect_intelligence` from an authorized connection scoped to the repository. Use these tool arguments.

```json
{
  "query": {
    "operation": "summary",
    "from": "cache.ts#find",
    "knowledge": "ecma262-2025"
  }
}
```

## Authorized web API

From a signed-in Sembrel page on the same origin, send this POST using the existing session. The account needs at least the viewer role for the selected repository. Supply the repository ID as `workspace`.

```js
const response = await fetch("/api/workspace", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    action: "code-intelligence",
    workspace: "REPOSITORY_ID",
    query: { operation: "summary", from: "cache.ts#find", knowledge: "ecma262-2025" }
  })
});
if (!response.ok) throw new Error(`Summary request failed (${response.status})`);
const { result } = await response.json();
```

## Read the result

- `sourceRevision` identifies the published source view. `paths` shows the bounded procedure findings and their evidence. An unresolved exit leaves subsequent behavior open. An assignment attempt leaves completion open.
- `persistence` and `metrics` describe reuse or recomputation of the procedural summary. An in-progress publication may return `incomplete`.
- `semanticEvidence` appears only when requested. Read the experimental findings with their own assumptions, applied contract citations, gaps and unresolved obligations. The typed view is calculated for that request.
- A value of kind `opaque-literal` with type `string` uses a response-local reference. It preserves equality without exposing the string. [Disclosure and cache migration](cognition-disclosure.md)

We verified all three interfaces on the same indexed fixture. On the fixture below, the review profile produced two grounded WeakMap applications and a scoped reuse finding. The Map-only profile had no applications and left reuse unresolved. The ordinary summary response omitted `semanticEvidence`.

```ts
const cache = new WeakMap();
export function find(key: object) {
  const found = cache.get(key);
  if (found !== undefined) return found;
  cache.set(key, 0);
  return 0;
}
```

Treat the returned source-derived details as repository data when sharing them. [Readiness, evidence and deployment limits](cognition-final.md)
