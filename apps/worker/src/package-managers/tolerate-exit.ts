/**
 * Wraps an audit fix command so that a non-zero exit is not a failed step. Audit fix commands exit non-zero
 * whenever advisories remain after fixing, which is a normal outcome (whether anything changed is decided by
 * the diff). Marking the step `continue-on-error` would keep the job green but still draw a red cross and an
 * error annotation on the step every run, so the exit is reported as a notice instead.
 */
export const tolerateExit = (command: string): string => {
  return [
    "status=0",
    `${command} || status=$?`,
    'if [ "${status}" -ne 0 ]; then',
    `  echo "::notice::${command} exited with \${status}, which is normal when some advisories cannot be fixed"`,
    "fi"
  ].join("\n");
};
