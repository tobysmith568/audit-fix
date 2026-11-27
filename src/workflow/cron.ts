/**
 * A weekday schedule whose time is derived from the repo name, so the same repo always gets the same time
 * but different repos spread out instead of all running at once. Times fall between 04:00 and 07:59 UTC.
 * Minutes avoid the very start of the hour, when GitHub's scheduler is busiest.
 */
export const staggeredCron = (repo: string): string => {
  const normalised = repo.toLowerCase();
  const hash = fnv1a(normalised);
  const minute = 3 + (hash % 55);
  const hour = 4 + ((hash >>> 8) % 4);
  return `${minute} ${hour} * * 1-5`;
};

/** 32-bit FNV-1a: tiny, deterministic and plenty good enough to spread repos around. */
const fnv1a = (text: string): number => {
  const bytes = new TextEncoder().encode(text);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
};
