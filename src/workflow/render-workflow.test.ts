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

  describe("for every registered package manager", () => {
    const render = (manager: (typeof packageManagers)[number]) => {
      const text = renderWorkflow([manager], settings);
      return { text, workflow: parse(text) as Workflow };
    };

    it("produces a fix job and a propose job", () => {
      for (const manager of packageManagers) {
        const { workflow } = render(manager);

        const jobs = Object.keys(workflow.jobs);
        expect(jobs).toEqual([`${manager.id}-fix`, `${manager.id}-propose`]);
      }
    });

    it("gives the job that runs repo code no ability to request a token", () => {
      for (const manager of packageManagers) {
        const { workflow } = render(manager);

        const fixJob = workflow.jobs[`${manager.id}-fix`];
        expect(fixJob?.permissions).toEqual({ contents: "read" });
      }
    });

    it("runs none of the repo's code in the job that can request a token", () => {
      for (const manager of packageManagers) {
        const { workflow } = render(manager);

        const proposeJob = workflow.jobs[`${manager.id}-propose`];
        const repoCode = [
          ...manager.setupSteps(),
          ...manager.installSteps(),
          ...manager.fixSteps()
        ];
        const repoRuns = repoCode.map(step => step.run).filter(run => run !== undefined);
        const repoActions = repoCode.map(step => step.uses).filter(uses => uses !== undefined);
        const proposeRuns = (proposeJob?.steps ?? []).map(step => step.run ?? "");
        const proposeActions = (proposeJob?.steps ?? []).map(step => step.uses ?? "");
        expect(proposeJob?.permissions).toEqual({ "id-token": "write", contents: "read" });
        for (const run of repoRuns) {
          expect(proposeRuns).not.toContain(run);
        }
        for (const action of repoActions) {
          const usesIt = proposeActions.some(proposeAction => proposeAction.startsWith(action));
          expect(usesIt).toBe(false);
        }
      }
    });

    it("only proposes if the fix job found a change", () => {
      for (const manager of packageManagers) {
        const { workflow } = render(manager);

        const proposeJob = workflow.jobs[`${manager.id}-propose`];
        expect(proposeJob?.needs).toBe(`${manager.id}-fix`);
        expect(proposeJob?.if).toBe(`needs.${manager.id}-fix.outputs.changed == 'true'`);
      }
    });

    it("restricts the patch, and what is applied from it, to the manager's tracked files", () => {
      for (const manager of packageManagers) {
        const { workflow } = render(manager);

        const fixRuns = (workflow.jobs[`${manager.id}-fix`]?.steps ?? []).map(
          step => step.run ?? ""
        );
        const proposeRuns = (workflow.jobs[`${manager.id}-propose`]?.steps ?? []).map(
          step => step.run ?? ""
        );
        const patchCommand = fixRuns.find(run => run.startsWith("git diff --binary"));
        const applyCommand = proposeRuns.find(run => run.startsWith("git apply"));
        const files = manager.trackedFiles.join(" ");
        const includes = manager.trackedFiles.map(file => `--include=${file}`).join(" ");
        expect(patchCommand).toBe(`git diff --binary -- ${files} > audit-fix.patch`);
        expect(applyCommand).toBe(`git apply ${includes} audit-fix.patch`);
      }
    });

    it("pushes to its own audit-fix branch", () => {
      for (const manager of packageManagers) {
        const { text } = render(manager);

        expect(text).toContain(`git checkout -B chore/audit-fix/${manager.id}`);
      }
    });

    it("pins every action to a full commit SHA", () => {
      for (const manager of packageManagers) {
        const { workflow } = render(manager);

        const steps = Object.values(workflow.jobs).flatMap(job => job.steps);
        const actions = steps.map(step => step.uses).filter(uses => uses !== undefined);
        expect(actions.length).toBeGreaterThan(0);
        for (const action of actions) {
          expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
        }
      }
    });

    it("is stable under Prettier, so repos that format their YAML see no churn", async () => {
      for (const manager of packageManagers) {
        const { text } = render(manager);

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

    it("serialises runs of the same repo so they cannot race on the branch", () => {
      const text = renderWorkflow([bun, npm], settings);

      const workflow = parse(text) as Workflow;
      expect(workflow.concurrency).toEqual({ group: "audit-fix", "cancel-in-progress": false });
    });

    it("gives each package manager its own independent job pair", () => {
      const text = renderWorkflow([bun, npm], settings);

      const workflow = parse(text) as Workflow;
      const jobNames = Object.keys(workflow.jobs);
      expect(jobNames).toEqual(["bun-fix", "bun-propose", "npm-fix", "npm-propose"]);
      expect(workflow.jobs["npm-propose"]?.needs).toBe("npm-fix");
    });
  });
});

interface WorkflowStep {
  name: string;
  uses?: string;
  run?: string;
}

interface Workflow {
  on: { schedule: { cron: string }[] };
  permissions: Record<string, string>;
  concurrency: Record<string, unknown>;
  jobs: Record<
    string,
    {
      needs?: string;
      if?: string;
      permissions: Record<string, string>;
      steps: WorkflowStep[];
    }
  >;
}
