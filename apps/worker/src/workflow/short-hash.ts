/**
 * A small, stable, non-cryptographic hash. It is used to name things (a branch for one version of a pipeline) and
 * to spread things out (cron times), never to protect anything, so 32 bits is plenty.
 */
export const fnv1a = (text: string): number => {
  const bytes = new TextEncoder().encode(text);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
};

/** The hash as exactly eight lower-case hex digits. */
export const shortHash = (text: string): string => {
  return fnv1a(text).toString(16).padStart(8, "0");
};
