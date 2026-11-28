import { SignJWT, importPKCS8 } from "jose";
import { nowSeconds, type Clock } from "../platform/clock";

/**
 * Authenticating as the GitHub App itself: a short-lived RS256 JWT signed with the app's private key.
 * GitHub hands out private keys as PKCS#1 ("BEGIN RSA PRIVATE KEY"), but WebCrypto (and so workerd) imports
 * only PKCS#8, so the key is converted here and forkers do not need an `openssl` step.
 */

export interface AppJwtOptions {
  appId: string;
  /** PKCS#1 or PKCS#8 PEM. Literal `\n` sequences are accepted, as secrets are often pasted with them. */
  privateKey: string;
  clock: Clock;
}

/** GitHub allows at most ten minutes. */
const lifetimeSeconds = 9 * 60;
/** Backdated, as GitHub recommends, to tolerate clock drift between us and them. */
const backdateSeconds = 60;

const pkcs1Header = "-----BEGIN RSA PRIVATE KEY-----";
const pkcs8Header = "-----BEGIN PRIVATE KEY-----";
const pkcs8Footer = "-----END PRIVATE KEY-----";

/** AlgorithmIdentifier { rsaEncryption, NULL }, which every RSA PKCS#8 key carries between its version and key. */
const rsaAlgorithmIdentifier = [
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00
];
const derInteger = 0x02;
const derOctetString = 0x04;
const derSequence = 0x30;

/** Returns the key as a PKCS#8 PEM, converting from PKCS#1 if needed. */
export const normalisePrivateKey = (pem: string): string => {
  const text = pem.replace(/\\n/g, "\n").trim();
  if (text.startsWith(pkcs8Header)) {
    const pkcs8 = derOf(text);
    return toPem(pkcs8Header, pkcs8, pkcs8Footer);
  }
  if (text.startsWith(pkcs1Header)) {
    const pkcs1 = derOf(text);
    const pkcs8 = wrapPkcs1(pkcs1);
    return toPem(pkcs8Header, pkcs8, pkcs8Footer);
  }
  throw new Error("The private key must be a PEM private key (PKCS#1 or PKCS#8)");
};

export const signAppJwt = async (options: AppJwtOptions): Promise<string> => {
  const normalised = normalisePrivateKey(options.privateKey);
  const key = await importPKCS8(normalised, "RS256");
  const issuedAt = nowSeconds(options.clock) - backdateSeconds;
  const builder = new SignJWT({})
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(options.appId)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + backdateSeconds + lifetimeSeconds);
  return builder.sign(key);
};

const derOf = (pem: string): Uint8Array => {
  const body = pem.replace(/-----(BEGIN|END)[^-]*-----/g, "").replace(/\s+/g, "");
  const binary = atob(body);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
};

const toPem = (header: string, der: Uint8Array, footer: string): string => {
  let binary = "";
  for (const byte of der) {
    binary += String.fromCharCode(byte);
  }
  const encoded = btoa(binary);
  const lines = encoded.match(/.{1,64}/g) ?? [];
  return [header, ...lines, footer].join("\n");
};

/** PrivateKeyInfo ::= SEQUENCE { version INTEGER 0, algorithm AlgorithmIdentifier, privateKey OCTET STRING }. */
const wrapPkcs1 = (pkcs1: Uint8Array): Uint8Array => {
  const version = [derInteger, 0x01, 0x00];
  const octets = derElement(derOctetString, pkcs1);
  const content = [...version, ...rsaAlgorithmIdentifier, ...octets];
  const bytes = Uint8Array.from(content);
  return derElement(derSequence, bytes);
};

const derElement = (tag: number, content: Uint8Array): Uint8Array => {
  const length = derLength(content.length);
  return Uint8Array.from([tag, ...length, ...content]);
};

const derLength = (length: number): number[] => {
  if (length < 0x80) {
    return [length];
  }
  const bytes: number[] = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining = Math.floor(remaining / 256);
  }
  return [0x80 | bytes.length, ...bytes];
};
