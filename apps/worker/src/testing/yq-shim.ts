import { dirname } from "node:path";

/*
 * The `yq` for tests that run the generated plan step. It is the real tool, because the step is nothing but yq
 * expressions and only the real one can say what they do. On GitHub's runners it is on the PATH. Anywhere else it is
 * the one mise installs from mise.toml, which is found even when mise is not activated in the shell running the tests.
 */

/** The body of a shim script that runs yq. Pass it as a shim named "yq" to `runJob`. */
export const yqShim = (): string => {
  const path = Bun.which("yq") ?? miseYq();
  if (path === null) {
    throw new Error(
      "These tests need yq. Run `mise install` in the repository (or put yq on your PATH)."
    );
  }
  return `exec "${path}" "$@"`;
};

/** The path of the yq that mise would use in this repository, or null when mise or yq is not there. */
const miseYq = (): string | null => {
  const mise = Bun.which("mise");
  if (mise === null) {
    return null;
  }
  const result = Bun.spawnSync([mise, "which", "yq"], { cwd: dirname(import.meta.dir) });
  if (result.exitCode !== 0) {
    return null;
  }
  const path = result.stdout.toString().trim();
  return path === "" ? null : path;
};
