/**
 * Runs independent pieces of work together and waits for every one, so a failure in one never stops the
 * others from running. If any failed, the first failure is thrown once they have all finished.
 */
export const runAll = async (tasks: readonly (() => Promise<void>)[]): Promise<void> => {
  const started = tasks.map(task => task());
  const results = await Promise.allSettled(started);
  const failure = results.find(result => result.status === "rejected");
  if (failure?.status === "rejected") {
    throw failure.reason;
  }
};
