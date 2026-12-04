import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createMcp } from "./mcp.ts";
import { authenticateMcp } from "./mcp-access.ts";
import { allow } from "./rate-limit.ts";
import { withStore } from "./store.ts";

const noStore = { "Cache-Control": "no-store" };

export async function handleMcpHttp(request: Request, database: string) {
  if (request.headers.has("origin")) return new Response("Use a native MCP client.", { status: 403, headers: noStore });
  const access = withStore(store => authenticateMcp(store, request.headers.get("authorization")), database);
  if (!access) return new Response("Provide a valid Sembrel bearer credential.", {
    status: 401, headers: { ...noStore, "WWW-Authenticate": 'Bearer realm="Sembrel"' },
  });
  if (!allow(`mcp:${access.workspace}:${access.actor}`, 240)) {
    return new Response("Too many requests for this credential. Retry in a minute.", { status: 429, headers: { ...noStore, "Retry-After": "60" } });
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...noStore, Allow: "POST" } });
  const server = createMcp(access.workspace, database, { scope: access.scope, actor: access.actor, transport: "remote" });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: 64 * 1024,
  });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(response.body, { status: response.status, headers });
  } finally { await server.close(); }
}
