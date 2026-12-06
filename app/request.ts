/** A failed workspace request. `status` is the HTTP status, or 0 when no response arrived. */
export class RequestError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "RequestError";
    this.status = status;
  }
}

export async function request<T = unknown>(body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch("/api/workspace", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new RequestError("Sembrel could not be reached. Check that it is still running, then try again.", 0);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new RequestError(payload.error ?? "Sembrel could not complete this request.", response.status);
  return payload.result as T;
}
