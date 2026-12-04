import { remoteMcpUrl } from "../../../core/mcp-access.ts";
import { handleVerificationUpload } from "../../../core/verification-http.ts";

export function POST(request: Request) {
  if (!remoteMcpUrl()) return new Response("Not found.", { status: 404 });
  return handleVerificationUpload(request);
}
