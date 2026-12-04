import { setting } from "../../../../core/env.ts";
import { limitedBody } from "../../../../core/github/client.ts";
import { handleDelivery, verifyDelivery } from "../../../../core/github/webhook.ts";
import { clientAddress } from "../../../../core/http.ts";
import { log } from "../../../../core/log.ts";
import { allow } from "../../../../core/rate-limit.ts";
import { withStore } from "../../../../core/store.ts";

export async function POST(request: Request) {
  const secret = setting("GITHUB_WEBHOOK_SECRET");
  if (!secret || secret.length < 24) return new Response("Webhook is not configured.", { status: 503 });
  if (!allow(`webhook:${clientAddress(request)}`, 1_200)) return new Response("Rate limited.", { status: 429, headers: { "Retry-After": "60" } });
  const signature = request.headers.get("x-hub-signature-256");
  if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) return new Response("Invalid signature.", { status: 401 });
  let payload: Buffer;
  try {
    // GitHub caps payloads at 25 MB; large pushes must not be silently dropped.
    payload = await limitedBody(request, 25 * 1024 * 1024);
  } catch {
    return new Response("Webhook payload is too large.", { status: 413 });
  }
  if (!verifyDelivery(payload, signature, secret)) {
    log("warn", "webhook.bad_signature", { address: clientAddress(request) });
    return new Response("Invalid signature.", { status: 401 });
  }
  const delivery = request.headers.get("x-github-delivery") ?? "";
  const event = request.headers.get("x-github-event") ?? "";
  try {
    const result = withStore(store => handleDelivery(store, delivery, event, payload));
    log("info", "webhook.received", { delivery, event, ...result });
    return Response.json(result, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SyntaxError || (error instanceof Error && ["ZodError"].includes(error.name)) ||
      (error instanceof Error && error.message === "Invalid GitHub delivery ID.")) {
      return new Response("Invalid webhook payload.", { status: 400 });
    }
    log("error", "webhook.failed", { delivery, event, error });
    return new Response("Could not record delivery. Redeliver from GitHub.", { status: 503 });
  }
}
