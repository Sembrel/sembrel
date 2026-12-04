import { remoteMcpUrl } from "../../../core/mcp-access.ts";
import { databasePath } from "../../../core/store.ts";

async function handle(request: Request) {
  if (!remoteMcpUrl()) return new Response("Not found.", { status: 404 });
  // CI test-result uploads share the remote credential model: POST /api/mcp?upload=test-results.
  if (request.method === "POST" && new URL(request.url).searchParams.get("upload") === "test-results") {
    const { handleVerificationUpload } = await import("../../../core/verification-http.ts");
    return handleVerificationUpload(request, databasePath());
  }
  const { handleMcpHttp } = await import("../../../core/mcp-http.ts");
  return handleMcpHttp(request, databasePath());
}

export { handle as POST, handle as GET, handle as DELETE };
