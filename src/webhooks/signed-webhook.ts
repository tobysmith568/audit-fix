/**
 * Test helper: builds a webhook delivery the way GitHub sends it, signed with the shared secret.
 * It is deliberately independent of the production signature verification, so the two check each other.
 */

export interface SignedWebhookOptions {
  /** The X-GitHub-Event name, for example "push". */
  event: string;
  /** Serialised as JSON unless it is already a string. */
  payload: unknown;
  secret: string;
  /** Defaults to "test-delivery". */
  deliveryId?: string;
  /** Defaults to https://audit-fix.test/webhook. */
  url?: string;
  /** Replaces the signature header. Null leaves the header out. Used to test rejection. */
  signature?: string | null;
}

export const signedWebhook = async (options: SignedWebhookOptions): Promise<Request> => {
  const body =
    typeof options.payload === "string" ? options.payload : JSON.stringify(options.payload);

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-github-event": options.event,
    "x-github-delivery": options.deliveryId ?? "test-delivery"
  };
  if (options.signature === undefined) {
    headers["x-hub-signature-256"] = await signWebhookBody(body, options.secret);
  } else if (options.signature !== null) {
    headers["x-hub-signature-256"] = options.signature;
  }

  const url = options.url ?? "https://audit-fix.test/webhook";
  return new Request(url, { method: "POST", headers, body });
};

/** The value of the X-Hub-Signature-256 header: "sha256=" and the hex HMAC of the body. */
export const signWebhookBody = async (body: string, secret: string): Promise<string> => {
  const encoder = new TextEncoder();
  const keyData = encoder.encode(secret);
  const bodyData = encoder.encode(body);
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("raw", keyData, algorithm, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, bodyData);
  const bytes = new Uint8Array(signature);
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `sha256=${hex}`;
};
