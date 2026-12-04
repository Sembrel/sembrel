import { hostAllowed, publicOrigin } from "../../../../core/config.ts";

export function GET(request: Request) {
  const host = request.headers.get("host");
  if (!hostAllowed(host)) return new Response("Not found", { status: 404 });
  // GitHub's setup query parameters do not establish authorization; the picker re-verifies access with the user's token.
  return new Response(null, { status: 303, headers: { Location: `${publicOrigin() ?? `http://${host}`}/?v=github`, "Cache-Control": "no-store" } });
}
