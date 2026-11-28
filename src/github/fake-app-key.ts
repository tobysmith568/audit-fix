import { exportPKCS8, generateKeyPair, type CryptoKey } from "jose";
import { createPrivateKey } from "node:crypto";

/**
 * Test support: a throwaway RSA key pair standing in for a GitHub App's private key, in both PEM formats
 * GitHub users meet (GitHub itself hands out PKCS#1; most tooling produces PKCS#8).
 */

export interface FakeAppKey {
  /** "BEGIN PRIVATE KEY". */
  pkcs8Pem: string;
  /** "BEGIN RSA PRIVATE KEY", the format GitHub downloads. */
  pkcs1Pem: string;
  /** For verifying what the private key signed. */
  publicKey: CryptoKey;
}

/** RSA key generation is slow and the key is a stateless throwaway, so one is generated per process. */
let shared: Promise<FakeAppKey> | undefined;

export const fakeAppKey = (): Promise<FakeAppKey> => {
  shared ??= generate();
  return shared;
};

const generate = async (): Promise<FakeAppKey> => {
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  const pkcs8Pem = await exportPKCS8(privateKey);
  const nodeKey = createPrivateKey(pkcs8Pem);
  const exported = nodeKey.export({ type: "pkcs1", format: "pem" });
  return { pkcs8Pem, pkcs1Pem: String(exported), publicKey };
};
