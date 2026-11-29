import { describe, expect, it } from "bun:test";
import { format } from "prettier";
import { parse } from "yaml";
import { bun } from "../package-managers/bun";
import { npm } from "../package-managers/npm";
import { packageManagers } from "../package-managers/registry";
import { renderWorkflow, type RenderSettings } from "./render-workflow";

describe("renderWorkflow", () => {
  const settings: RenderSettings = {
    brokerUrl: "https://audit-fix.example.workers.dev",
    cron: "17 6 * * 1-5"
  };

  describe("golden files", () => {
    // Regenerate with: UPDATE_GOLDENS=1 bun test src/workflow/render-workflow.test.ts
    const cases = [
      { name: "bun", managers: [bun] },
      { name: "npm", managers: [npm] },
      { name: "bun-npm", managers: [bun, npm] }
    ];

    for (const { name, managers } of cases) {
      it(`renders ${name} exactly as the golden file`, async () => {
        const rendered = renderWorkflow(managers, settings);

        const path = `${import.meta.dir}/goldens/${name}.yml`;
        if (process.env["UPDATE_GOLDENS"] === "1") {
          await Bun.write(path, rendered);
        }
        const golden = await Bun.file(path).text();
        expect(rendered).toBe(golden);
      });
    }
  });

  describe("the jobs", () => {
    const render = () => {
      const text = renderWorkflow(packageManagers, settings);
      return { text, workflow: parse(text) as Workflow };
    };

    it("is a plan job and, for each package manager, a fix job and a propose job, whatever lockfiles a repo has", () => {
      const { workflow } = render();

      const expected = packageManagers.flatMap(manager => [
        `${manager.id}-fix`,
        `${manager.id}-propose`
      ]);
      const jobNames = Object.keys(workflow.jobs);
      expect(jobNames).toEqual(["plan", ...expected]);
    });

    it("renders the same pipeline for a repo with any lockfiles, so adding one never changes it", () => {
      const first = renderWorkflow(packageManagers, settings);
      const second = renderWorkflow(packageManagers, settings);

      expect(first).toBe(second);
    });

    it("makes each manager's matrix from that manager's lockfiles, in both of its jobs, without one failing leg stopping the others", () => {
      const { workflow } = render();

      for (const manager of packageManagers) {
        for (const name of ["fix", "propose"]) {
          const job = workflow.jobs[`${manager.id}-${name}`];
          expect(job?.strategy?.["fail-fast"]).toBe(false);
          expect(job?.strategy?.matrix).toEqual({
            include: `\${{ fromJSON(needs.plan.outputs.${manager.id}) }}`
          });
        }
        const fix = workflow.jobs[`${manager.id}-fix`];
        expect(fix?.needs).toBe("plan");
        expect(fix?.if).toBe(`needs.plan.outputs.${manager.id} != '[]'`);
      }
    });

    it("gives the jobs that read the repo or run its code no ability to request a token", () => {
      const { workflow } = render();

      expect(workflow.jobs["plan"]?.permissions).toEqual({ contents: "read" });
      for (const manager of packageManagers) {
        expect(workflow.jobs[`${manager.id}-fix`]?.permissions).toEqual({ contents: "read" });
      }
    });

    it("lets only the propose jobs request a token", () => {
      const { workflow } = render();

      for (const manager of packageManagers) {
        expect(workflow.jobs[`${manager.id}-propose`]?.permissions).toEqual({
          "id-token": "write",
          contents: "read"
        });
      }
    });

    it("runs none of the repo's code in the jobs that can request a token", () => {
      const { workflow } = render();

      const repoCode = packageManagers.flatMap(manager => [
        ...manager.setupSteps(),
        ...manager.installSteps(),
        ...manager.fixSteps()
      ]);
      const repoRuns = repoCode.map(step => step.run).filter(run => run !== undefined);
      const repoActions = repoCode.map(step => step.uses).filter(uses => uses !== undefined);
      for (const manager of packageManagers) {
        const proposeJob = workflow.jobs[`${manager.id}-propose`];
        const proposeRuns = (proposeJob?.steps ?? []).map(step => step.run ?? "");
        const proposeActions = (proposeJob?.steps ?? []).map(step => step.uses ?? "");
        for (const run of repoRuns) {
          const runsIt = proposeRuns.some(proposeRun => proposeRun.includes(run));
          expect(runsIt).toBe(false);
        }
        for (const action of repoActions) {
          const usesIt = proposeActions.some(proposeAction => proposeAction.startsWith(action));
          expect(usesIt).toBe(false);
        }
      }
    });

    it("takes the lockfiles to propose from the plan job and never from the jobs that run repo code", () => {
      const { text } = render();

      expect(text).not.toContain("needs.bun-fix.outputs");
      expect(text).not.toContain("needs.npm-fix.outputs");
    });

    it("proposes even when some fix legs failed, but not when the run was cancelled or the plan failed", () => {
      const { workflow } = render();

      for (const manager of packageManagers) {
        const proposeJob = workflow.jobs[`${manager.id}-propose`];
        expect(proposeJob?.needs).toEqual(["plan", `${manager.id}-fix`]);
        expect(proposeJob?.if).toBe(
          `!cancelled() && needs.plan.result == 'success' && needs.plan.outputs.${manager.id} != '[]'`
        );
      }
    });

    it("applies the patch, asks for a token and pushes only when the lockfile has a patch", () => {
      const { workflow } = render();

      for (const manager of packageManagers) {
        const steps = workflow.jobs[`${manager.id}-propose`]?.steps ?? [];
        for (const name of ["Apply patch", "Get token", "Push branch"]) {
          const step = steps.find(candidate => candidate.name === name);
          expect(step?.if).toBe("steps.patch.outputs.changed == 'true'");
        }
      }
    });

    it("runs exactly the manager's own steps in its fix job, with no conditions on which manager it is", () => {
      const { text, workflow } = render();

      for (const manager of packageManagers) {
        const steps = workflow.jobs[`${manager.id}-fix`]?.steps ?? [];
        const names = steps.map(step => step.name);
        const repoSteps = [
          ...manager.setupSteps(),
          ...manager.installSteps(),
          ...manager.fixSteps()
        ];
        for (const repoStep of repoSteps) {
          expect(names).toContain(repoStep.name);
        }
        for (const other of packageManagers.filter(candidate => candidate.id !== manager.id)) {
          const otherNames = other.setupSteps().map(step => step.name);
          for (const name of otherNames) {
            expect(names).not.toContain(name);
          }
        }
      }
      expect(text).not.toContain("matrix.manager");
    });

    it("installs and fixes in the lockfile's directory, and sets the tools up where the job starts", () => {
      const { workflow } = render();

      for (const manager of packageManagers) {
        const steps = workflow.jobs[`${manager.id}-fix`]?.steps ?? [];
        for (const repoStep of [...manager.installSteps(), ...manager.fixSteps()]) {
          const step = steps.find(candidate => candidate.name === repoStep.name);
          expect(step?.["working-directory"]).toBe("${{ matrix.prefix || '.' }}");
        }
        for (const repoStep of manager.setupSteps()) {
          const step = steps.find(candidate => candidate.name === repoStep.name);
          expect(step?.["working-directory"]).toBeUndefined();
        }
      }
    });

    it("makes the patch from the repo root, from the manager's own files under the lockfile's directory only", () => {
      const { workflow } = render();

      for (const manager of packageManagers) {
        const steps = workflow.jobs[`${manager.id}-fix`]?.steps ?? [];
        const patch = steps.find(step => step.name === "Create patch");
        const files = manager.trackedFiles.map(file => `"\${PREFIX}${file}"`).join(" ");
        expect(patch?.["working-directory"]).toBeUndefined();
        expect(patch?.env).toEqual({ PREFIX: "${{ matrix.prefix }}" });
        expect(patch?.run).toContain(`git diff --binary -- ${files} > audit-fix.patch`);
      }
    });

    it("names each patch after its lockfile, applies only that manager's files from it, and pushes the lockfile's own branch", () => {
      const { text, workflow } = render();

      for (const manager of packageManagers) {
        const steps = workflow.jobs[`${manager.id}-propose`]?.steps ?? [];
        const upload = (workflow.jobs[`${manager.id}-fix`]?.steps ?? []).find(
          step => step.name === "Upload patch"
        );
        const download = steps.find(step => step.name === "Download patch");
        const apply = steps.find(step => step.name === "Apply patch");
        const includes = manager.trackedFiles
          .map(file => `--include="\${PREFIX}${file}"`)
          .join(" ");
        expect(upload?.with?.["name"]).toBe("audit-fix-patch-${{ matrix.key }}");
        expect(download?.with?.["name"]).toBe("audit-fix-patch-${{ matrix.key }}");
        expect(apply?.run).toContain(`git apply ${includes} audit-fix.patch`);
      }
      expect(text).toContain('git checkout -B "chore/audit-fix/${KEY}"');
    });

    it("pins every action to a full commit SHA", () => {
      const { workflow } = render();

      const steps = Object.values(workflow.jobs).flatMap(job => job.steps);
      const actions = steps.map(step => step.uses).filter(uses => uses !== undefined);
      expect(actions.length).toBeGreaterThan(0);
      for (const action of actions) {
        expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
      }
    });

    it("is stable under Prettier, so repos that format their YAML see no churn", async () => {
      for (const managers of [[bun], [npm], packageManagers]) {
        const text = renderWorkflow(managers, settings);

        const formatted = await format(text, { parser: "yaml" });
        const wide = await format(text, { parser: "yaml", printWidth: 100 });

        expect(formatted).toBe(text);
        expect(wide).toBe(text);
      }
    });
  });

  describe("settings", () => {
    it("writes the schedule and the broker address into the pipeline", () => {
      const text = renderWorkflow([bun], { brokerUrl: "https://broker.test", cron: "5 5 * * 1-5" });

      const workflow = parse(text) as Workflow;
      expect(workflow.on.schedule).toEqual([{ cron: "5 5 * * 1-5" }]);
      expect(text).toContain("BROKER_URL: https://broker.test");
    });
  });

  describe("independence", () => {
    it("reaches nothing but GitHub and the Worker it was rendered for, so a fork depends on no one else's hosting", () => {
      const brokerUrl = "https://my-own-worker.example.workers.dev";

      const text = renderWorkflow([bun, npm], { brokerUrl, cron: "5 5 * * 1-5" });

      const urls = text.match(/https?:\/\/[^\s"')/]+/g) ?? [];
      const hostNames = urls.map(url => url.replace(/^https?:\/\/(?:[^@/]+@)?/, ""));
      const hosts = [...new Set(hostNames)].sort();
      expect(hosts).toEqual(["github.com", "my-own-worker.example.workers.dev"]);
    });

    it("runs only actions pinned to a commit", () => {
      const text = renderWorkflow([bun, npm], settings);

      const uses = [...text.matchAll(/^\s*(?:- )?uses: (\S+)/gm)].map(match => match[1] ?? "");
      expect(uses.length).toBeGreaterThan(0);
      for (const reference of uses) {
        expect(reference).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
      }
    });
  });

  describe("input checks", () => {
    it("refuses to render a workflow with no package managers", () => {
      const render = () => renderWorkflow([], settings);

      expect(render).toThrow("at least one package manager");
    });

    it("refuses duplicate package managers", () => {
      const render = () => renderWorkflow([bun, bun], settings);

      expect(render).toThrow("must be unique");
    });
  });

  describe("the shape of the whole pipeline", () => {
    it("is read-only by default, with no permissions at the workflow level", () => {
      const text = renderWorkflow([bun, npm], settings);

      const workflow = parse(text) as Workflow;
      expect(workflow.permissions).toEqual({});
    });

    it("serialises runs of the same repo so they cannot race on the branches", () => {
      const text = renderWorkflow([bun, npm], settings);

      const workflow = parse(text) as Workflow;
      expect(workflow.concurrency).toEqual({ group: "audit-fix", "cancel-in-progress": false });
    });
  });
});

interface WorkflowStep {
  name: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  "working-directory"?: string;
}

interface Workflow {
  on: { schedule: { cron: string }[] };
  permissions: Record<string, string>;
  concurrency: Record<string, unknown>;
  jobs: Record<
    string,
    {
      needs?: string | string[];
      if?: string;
      permissions: Record<string, string>;
      strategy?: Record<string, unknown>;
      steps: WorkflowStep[];
    }
  >;
}
