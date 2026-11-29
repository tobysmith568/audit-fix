import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRepoDirectory, runJob, type JobResult } from "./run-workflow-steps";

describe("runJob (the test harness for generated workflows)", () => {
  const disposers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) {
      await dispose();
    }
  });

  /** Runs one job of a small workflow, against a repo with the given files, and cleans up afterwards. */
  const run = async (
    workflow: string,
    options: {
      job?: string;
      files?: Record<string, string>;
      shims?: Record<string, string>;
      needs?: Record<string, { outputs: Record<string, string>; result?: string }>;
      matrix?: Record<string, string>;
      stopBefore?: string;
      artifactsDir?: string;
    } = {}
  ): Promise<JobResult> => {
    const repo = await createRepoDirectory(options.files ?? { "file.txt": "hello\n" });
    const temporaryRoot = tmpdir();
    const artifactPrefix = join(temporaryRoot, "audit-fix-artifacts-");
    const artifactsDir = options.artifactsDir ?? (await mkdtemp(artifactPrefix));
    const result = await runJob({
      workflow,
      job: options.job ?? "main",
      repo: repo.path,
      artifactsDir,
      shims: options.shims,
      needs: options.needs,
      matrix: options.matrix,
      stopBefore: options.stopBefore
    });
    disposers.push(repo.dispose, result.dispose);
    return result;
  };

  const statusOf = (result: JobResult, name: string): string | undefined => {
    return result.steps.find(step => step.name === name)?.status;
  };

  describe("running scripts", () => {
    it("runs steps in order and captures their output", async () => {
      const workflow = job(`
        - name: One
          run: echo first
        - name: Two
          run: echo second
      `);

      const result = await run(workflow);

      expect(result.conclusion).toBe("success");
      const outputs = result.steps.map(step => step.stdout);
      expect(outputs).toEqual(["first\n", "second\n"]);
    });

    it("stops at the first failing step, as bash -e does, and leaves the rest not run", async () => {
      const workflow = job(`
        - name: Fails
          run: |
            false
            echo not reached
        - name: After
          run: echo after
      `);

      const result = await run(workflow);

      expect(result.conclusion).toBe("failure");
      const failsStatus = statusOf(result, "Fails");
      expect(failsStatus).toBe("failed");
      expect(result.steps[0]?.stdout).toBe("");
      const afterStatus = statusOf(result, "After");
      expect(afterStatus).toBe("not-run");
    });

    it("fails a pipeline when an early command fails, because pipefail is on", async () => {
      const workflow = job(`
        - name: Pipe
          run: false | cat
      `);

      const result = await run(workflow);

      const pipeStatus = statusOf(result, "Pipe");
      expect(pipeStatus).toBe("failed");
    });

    it("lets a step marked continue-on-error fail without failing the job", async () => {
      const workflow = job(`
        - name: Tolerated
          run: exit 3
          continue-on-error: true
        - name: After
          run: echo after
      `);

      const result = await run(workflow);

      expect(result.conclusion).toBe("success");
      const toleratedStatus = statusOf(result, "Tolerated");
      expect(toleratedStatus).toBe("ignored-failure");
      const afterStatus = statusOf(result, "After");
      expect(afterStatus).toBe("success");
    });

    it("puts shims ahead of the real commands", async () => {
      const workflow = job(`
        - name: Shimmed
          run: git --version
      `);

      const result = await run(workflow, { shims: { git: 'echo "shimmed git $*"' } });

      expect(result.steps[0]?.stdout).toBe("shimmed git --version\n");
    });

    it("stops before a named step and leaves it and the later steps not run", async () => {
      const workflow = job(`
        - name: First
          run: echo 1
        - name: Second
          run: echo 2
        - name: Third
          run: echo 3
      `);

      const result = await run(workflow, { stopBefore: "Second" });

      const statuses = result.steps.map(step => step.status);
      expect(statuses).toEqual(["success", "not-run", "not-run"]);
      expect(result.conclusion).toBe("success");
    });
  });

  describe("outputs, conditions and expressions", () => {
    it("reads step outputs written to GITHUB_OUTPUT into conditions and job outputs", async () => {
      const workflow = job(
        `
        - name: Detect
          id: detect
          run: echo "changed=true" >> "$GITHUB_OUTPUT"
        - name: Runs
          if: steps.detect.outputs.changed == 'true'
          run: echo ran
        - name: Skipped
          if: steps.detect.outputs.changed == 'false'
          run: echo not-ran
      `,
        { outputs: "      changed: ${{ steps.detect.outputs.changed }}" }
      );

      const result = await run(workflow);

      const runsStatus = statusOf(result, "Runs");
      expect(runsStatus).toBe("success");
      const skippedStatus = statusOf(result, "Skipped");
      expect(skippedStatus).toBe("skipped");
      expect(result.outputs).toEqual({ changed: "true" });
    });

    it("treats an output that was never written as an empty string", async () => {
      const workflow = job(
        `
        - name: Detect
          id: detect
          run: "true"
        - name: Skipped
          if: steps.detect.outputs.changed == 'true'
          run: echo no
        - name: Runs
          if: steps.detect.outputs.changed != 'true'
          run: echo yes
      `,
        { outputs: "      changed: ${{ steps.detect.outputs.changed }}" }
      );

      const result = await run(workflow);

      const skippedStatus = statusOf(result, "Skipped");
      expect(skippedStatus).toBe("skipped");
      const runsStatus = statusOf(result, "Runs");
      expect(runsStatus).toBe("success");
      expect(result.outputs).toEqual({ changed: "" });
    });

    it("substitutes expressions in scripts and environment variables before running them", async () => {
      const workflow = job(`
        - name: Produce
          id: produce
          run: echo "token=secret-value" >> "$GITHUB_OUTPUT"
        - name: Consume
          env:
            TOKEN: \${{ steps.produce.outputs.token }}
          run: echo "repo=\${{ github.repository }} token=$TOKEN"
      `);

      const result = await run(workflow);

      expect(result.steps[1]?.stdout).toBe("repo=me/app token=secret-value\n");
    });

    it("skips a whole job whose condition on another job's outputs is false", async () => {
      const workflow = job(
        `
        - name: Never
          run: echo never
      `,
        { jobIf: "needs.other.outputs.changed == 'true'" }
      );

      const result = await run(workflow, { needs: { other: { outputs: { changed: "" } } } });

      expect(result.conclusion).toBe("skipped");
      expect(result.steps).toEqual([]);
    });

    it("runs a job whose condition on another job's outputs is true", async () => {
      const workflow = job(
        `
        - name: Runs
          run: echo ran
      `,
        { jobIf: "needs.other.outputs.changed == 'true'" }
      );

      const result = await run(workflow, { needs: { other: { outputs: { changed: "true" } } } });

      expect(result.conclusion).toBe("success");
    });

    it("understands && between comparisons, always() and !cancelled()", async () => {
      const workflow = job(
        `
        - name: Runs
          run: echo ran
      `,
        {
          jobIf: `"!cancelled() && always() && needs.other.result == 'success' && needs.other.outputs.count != '0'"`
        }
      );

      const ran = await run(workflow, {
        needs: { other: { outputs: { count: "2" } } }
      });
      const failed = await run(workflow, {
        needs: { other: { outputs: { count: "2" }, result: "failure" } }
      });
      const empty = await run(workflow, {
        needs: { other: { outputs: { count: "0" } } }
      });

      expect(ran.conclusion).toBe("success");
      expect(failed.conclusion).toBe("skipped");
      expect(empty.conclusion).toBe("skipped");
    });

    it("accepts a condition wrapped in an expression", async () => {
      const workflow = job(
        `
        - name: Runs
          run: echo ran
      `,
        { jobIf: "${{ matrix.manager == 'bun' }}" }
      );

      const bun = await run(workflow, { matrix: { manager: "bun" } });
      const npm = await run(workflow, { matrix: { manager: "npm" } });

      expect(bun.conclusion).toBe("success");
      expect(npm.conclusion).toBe("skipped");
    });

    it("gives a step a condition on the matrix leg it is running for", async () => {
      const workflow = job(`
        - name: Only bun
          if: matrix.manager == 'bun'
          run: echo bun
        - name: Only npm
          if: matrix.manager == 'npm'
          run: echo npm
      `);

      const result = await run(workflow, { matrix: { manager: "npm" } });

      const firstActual = statusOf(result, "Only bun");
      expect(firstActual).toBe("skipped");
      const secondActual = statusOf(result, "Only npm");
      expect(secondActual).toBe("success");
    });

    it("refuses expressions it does not understand, rather than guessing", async () => {
      const workflow = job(`
        - name: Complicated
          if: contains(github.ref, 'main')
          run: echo hi
      `);

      const attempt = run(workflow);

      await expect(attempt).rejects.toThrow(
        "cannot evaluate the condition: contains(github.ref, 'main')"
      );
    });

    it("refuses references it cannot resolve", async () => {
      const workflow = job(`
        - name: Unknown
          run: echo "\${{ secrets.TOKEN }}"
      `);

      const attempt = run(workflow);

      await expect(attempt).rejects.toThrow("cannot resolve the reference: secrets.TOKEN");
    });
  });

  describe("simulated actions", () => {
    const checkout = `
        - name: Checkout
          uses: actions/checkout@${"a".repeat(40)}
    `;

    it("checkout copies the repo into a git working tree with the files committed", async () => {
      const workflow = job(`${checkout}
        - name: Inspect
          run: |
            cat file.txt
            git status --porcelain
            git log --format=%s
      `);

      const result = await run(workflow, {
        files: { "file.txt": "hello\n", "dir/nested.txt": "x" }
      });

      expect(result.steps[1]?.stdout).toBe("hello\ninit\n");
    });

    it("passes a file between jobs as an artifact", async () => {
      const temporaryRoot = tmpdir();
      const sharedPrefix = join(temporaryRoot, "audit-fix-shared-");
      const artifactsDir = await mkdtemp(sharedPrefix);
      const producer = job(`${checkout}
        - name: Write
          run: echo made-in-job-one > made.txt
        - name: Upload
          uses: actions/upload-artifact@${"b".repeat(40)}
          with:
            name: thing
            path: made.txt
      `);
      const consumer = job(`${checkout}
        - name: Download
          uses: actions/download-artifact@${"c".repeat(40)}
          with:
            name: thing
        - name: Read
          run: cat made.txt
      `);

      const first = await run(producer, { artifactsDir });
      const second = await run(consumer, { artifactsDir });

      expect(first.conclusion).toBe("success");
      expect(second.steps[2]?.stdout).toBe("made-in-job-one\n");
    });

    it("fails an upload when its file is missing and the step asks for that", async () => {
      const workflow = job(`${checkout}
        - name: Upload
          uses: actions/upload-artifact@${"b".repeat(40)}
          with:
            name: thing
            path: missing.txt
            if-no-files-found: error
      `);

      const result = await run(workflow);

      const uploadStatus = statusOf(result, "Upload");
      expect(uploadStatus).toBe("failed");
      expect(result.conclusion).toBe("failure");
    });

    it("fails a download of an artifact that was never uploaded", async () => {
      const workflow = job(`${checkout}
        - name: Download
          uses: actions/download-artifact@${"c".repeat(40)}
          with:
            name: never-uploaded
      `);

      const result = await run(workflow);

      const downloadStatus = statusOf(result, "Download");
      expect(downloadStatus).toBe("failed");
    });

    it("skips actions it does not simulate", async () => {
      const workflow = job(`
        - name: Setup
          uses: oven-sh/setup-bun@${"d".repeat(40)}
        - name: After
          run: echo ok
      `);

      const result = await run(workflow);

      const setupStatus = statusOf(result, "Setup");
      expect(setupStatus).toBe("skipped");
      const afterStatus = statusOf(result, "After");
      expect(afterStatus).toBe("success");
    });
  });

  describe("working directories and matrix values", () => {
    it("runs a step in its working-directory, relative to the checkout", async () => {
      const workflow = job(`
        - name: Checkout
          uses: actions/checkout@v1
        - name: Here
          working-directory: apps/web
          run: pwd
        - name: Root
          run: pwd
      `);

      const result = await run(workflow, { files: { "apps/web/a.txt": "x" } });

      const here = result.steps.find(step => step.name === "Here")?.stdout.trim() ?? "";
      const root = result.steps.find(step => step.name === "Root")?.stdout.trim() ?? "";
      expect(here).toBe(`${root}/apps/web`);
    });

    it("fills in a matrix value in a working-directory, an environment variable and a script", async () => {
      const workflow = job(`
        - name: Checkout
          uses: actions/checkout@v1
        - name: Here
          working-directory: \${{ matrix.directory }}
          env:
            KEY: \${{ matrix.key }}
          run: echo "\${KEY} in $(basename "$PWD") for \${{ matrix.manager }}"
      `);

      const result = await run(workflow, {
        files: { "apps/web/a.txt": "x" },
        matrix: { directory: "apps/web", key: "bun-apps-web", manager: "bun" }
      });

      expect(result.steps.at(-1)?.stdout).toBe("bun-apps-web in web for bun\n");
    });
  });

  describe("alternatives in an expression", () => {
    it("uses the reference unless it is empty, and then the literal", async () => {
      const workflow = job(`
        - name: Print
          env:
            WHERE: \${{ matrix.prefix || '.' }}
          run: echo "\${WHERE}"
      `);

      const root = await run(workflow, { matrix: { prefix: "" } });
      const nested = await run(workflow, { matrix: { prefix: "apps/web/" } });

      expect(root.steps[0]?.stdout).toBe(".\n");
      expect(nested.steps[0]?.stdout).toBe("apps/web/\n");
    });
  });

  describe("artifacts", () => {
    it("fills in a matrix value in an artifact's name, and keeps each artifact apart", async () => {
      const workflow = job(`
        - name: Checkout
          uses: actions/checkout@v1
        - name: Write
          run: echo "\${{ matrix.key }}" > out.txt
        - name: Upload
          uses: actions/upload-artifact@v1
          with:
            name: result-\${{ matrix.key }}
            path: out.txt
      `);
      const temporaryRoot = tmpdir();
      const artifactPrefix = join(temporaryRoot, "audit-fix-artifacts-");
      const artifactsDir = await mkdtemp(artifactPrefix);

      await run(workflow, { artifactsDir, matrix: { key: "a" } });
      await run(workflow, { artifactsDir, matrix: { key: "b" } });

      const firstPath = join(artifactsDir, "result-a", "out.txt");
      const secondPath = join(artifactsDir, "result-b", "out.txt");
      const first = await readFile(firstPath, "utf8");
      const second = await readFile(secondPath, "utf8");
      expect([first, second]).toEqual(["a\n", "b\n"]);
    });
  });

  describe("createRepoDirectory", () => {
    it("writes files, including in nested directories", async () => {
      const repo = await createRepoDirectory({ "a.txt": "A", "deep/er/b.txt": "B" });
      disposers.push(repo.dispose);

      const nestedPath = join(repo.path, "deep/er/b.txt");
      const nested = await readFile(nestedPath, "utf8");

      expect(nested).toBe("B");
    });
  });
});

interface JobOptions {
  outputs?: string;
  jobIf?: string;
}

/** A workflow with one job called "main", from the YAML of its steps. */
const job = (steps: string, options: JobOptions = {}): string => {
  const lines = ["jobs:", "  main:"];
  if (options.jobIf !== undefined) {
    lines.push(`    if: ${options.jobIf}`);
  }
  if (options.outputs !== undefined) {
    lines.push("    outputs:", options.outputs);
  }
  lines.push("    steps:", steps);
  return lines.join("\n");
};
