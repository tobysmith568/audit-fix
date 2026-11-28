/**
 * Checking that a webhook delivery really came from GitHub: the X-Hub-Signature-256 header is the hex HMAC-SHA256
 * of the exact bytes of the body, keyed with the webhook secret. This runs before the body is parsed into anything.
 */

export type SignatureCheck = { ok: true } | { ok: false; reason: string };

const headerPattern = /^sha256=([0-9a-f]{64})$/i;

export const verifyWebhookSignature = async (
  body: ArrayBuffer,
  header: string | null,
  secret: string
): Promise<SignatureCheck> => {
  if (header === null) {
    return { ok: false, reason: "the signature header is missing" };
  }
  const match = headerPattern.exec(header);
  if (!match) {
    return { ok: false, reason: "the signature header is not sha256=<64 hex digits>" };
  }

  const expected = fromHex(match[1] ?? "");
  const encoder = new TextEncoder();
  const keyData = encoder.encode(secret);
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("raw", keyData, algorithm, false, ["verify"]);
  // verify compares in constant time, so a wrong signature reveals nothing about how much of it was right.
  const valid = await crypto.subtle.verify("HMAC", key, expected, body);
  return valid ? { ok: true } : { ok: false, reason: "the signature does not match the body" };
};

const fromHex = (hex: string): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    const pair = hex.slice(index * 2, index * 2 + 2);
    bytes[index] = Number.parseInt(pair, 16);
  }
  return bytes;
};
