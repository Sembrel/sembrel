import { hostAllowed } from "../../../../core/config.ts";
import { errorResponse, sessionToken } from "../../../../core/http.ts";
import { projectIcon } from "../../../../core/project-icons.ts";

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("workspace");
  const headers = { "Cache-Control": "private, no-store", "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" };
  if (!hostAllowed(request.headers.get("host")) || request.headers.get("sec-fetch-site") === "cross-site" || !id || id.length > 128) return new Response(null, { status: 404, headers });
  try {
    const image = await projectIcon(sessionToken(request), id);
    return image ? new Response(Uint8Array.from(image), { headers: { ...headers, "Content-Type": "image/png" } })
      : new Response(null, { status: 404, headers });
  } catch (error) { return errorResponse(error, "project-icon"); }
}
