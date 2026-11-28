/** Source of the current time, injected so tests never depend on the wall clock. */
export interface Clock {
  /** Milliseconds since the Unix epoch. */
  now(): number;
}

export const systemClock: Clock = {
  now: () => Date.now()
};

export const nowSeconds = (clock: Clock): number => {
  const milliseconds = clock.now();
  return Math.floor(milliseconds / 1000);
};
