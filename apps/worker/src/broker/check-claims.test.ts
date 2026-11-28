import { describe, expect, it } from "bun:test";
import { checkClaims, checkWorkflowRef } from "./check-claims";
import type { OidcClaims } from "./oidc";

describe("claim checks", () => {
  const claims = (overrides: Partial<OidcClaims> = {}): OidcClaims => ({
    repository: "me/app",
    repository_owner: "me",
    event_name: "schedule",
    job_workflow_ref: "me/app/.github/workflows/audit-fix.yml@refs/heads/main",
    ...overrides
  });
  const context = { allowedOwners: ["me", "my-org"] };
  const decide = (overrides: Partial<OidcClaims> = {}, allowedOwners = context.allowedOwners) => {
    const subject = claims(overrides);
    return checkClaims(subject, { allowedOwners });
  };
  const decideRef = (overrides: Partial<OidcClaims>, defaultBranch: string) => {
    const subject = claims(overrides);
    return checkWorkflowRef(subject, defaultBranch);
  };

  describe("checkClaims", () => {
    it("allows a scheduled run in an allowed owner's repo, naming the repo", () => {
      const decision = decide();

      expect(decision).toEqual({ kind: "allow", repo: "me/app" });
    });

    it("allows a manually dispatched run", () => {
      const decision = decide({ event_name: "workflow_dispatch" });

      expect(decision.kind).toBe("allow");
    });

    it("allows any owner on the list, and compares the owner without regard to case", () => {
      const decision = decide({ repository: "My-Org/tool", repository_owner: "My-Org" });

      expect(decision).toEqual({ kind: "allow", repo: "My-Org/tool" });
    });

    it.each([
      "push",
      "pull_request",
      "pull_request_target",
      "repository_dispatch",
      "workflow_run",
      "release",
      "issue_comment",
      ""
    ])("rejects a run triggered by %p", event => {
      const decision = decide({ event_name: event });

      expect(decision).toMatchObject({ kind: "reject" });
      const mentionsEvent = expect.stringContaining("event");
      expect(decision).toHaveProperty("reason", mentionsEvent);
    });

    it("rejects an owner that is not on the list", () => {
      const decision = decide({ repository: "stranger/app", repository_owner: "stranger" });

      expect(decision).toEqual({ kind: "reject", reason: "the owner stranger is not allowed" });
    });

    it("rejects an owner that merely starts with an allowed one", () => {
      const decision = decide({ repository: "me-too/app", repository_owner: "me-too" });

      expect(decision.kind).toBe("reject");
    });

    it("rejects when the owner claim and the repository disagree, even if the claim is allowed", () => {
      const decision = decide({ repository: "stranger/app", repository_owner: "me" });

      expect(decision).toEqual({
        kind: "reject",
        reason: "the repository does not belong to the repository owner claim"
      });
    });

    it("rejects when the repository is allowed only by its claimed owner", () => {
      const decision = decide({ repository: "me/app", repository_owner: "stranger" }, ["stranger"]);

      expect(decision.kind).toBe("reject");
    });

    it.each(["app", "me/app/extra", "/app", "me/", "me/ app", "me/app\n", ""])(
      "rejects the malformed repository %p",
      repository => {
        const decision = decide({ repository });

        expect(decision).toEqual({
          kind: "reject",
          reason: "the repository claim is not owner/name"
        });
      }
    );

    it("rejects everyone when no owner is allowed", () => {
      const decision = decide({}, []);

      expect(decision.kind).toBe("reject");
    });
  });

  describe("checkWorkflowRef", () => {
    it("allows the pipeline file on the default branch", () => {
      const decision = decideRef({}, "main");

      expect(decision).toEqual({ kind: "allow", repo: "me/app" });
    });

    it("follows the repo's default branch, whatever it is called", () => {
      const ref = "me/app/.github/workflows/audit-fix.yml@refs/heads/trunk";

      const onTrunk = decideRef({ job_workflow_ref: ref }, "trunk");
      const onMain = decideRef({ job_workflow_ref: ref }, "main");

      expect(onTrunk.kind).toBe("allow");
      expect(onMain.kind).toBe("reject");
    });

    it.each([
      ["a feature branch", "me/app/.github/workflows/audit-fix.yml@refs/heads/feature"],
      ["a pull request merge ref", "me/app/.github/workflows/audit-fix.yml@refs/pull/1/merge"],
      [
        "a tag with the default branch's name",
        "me/app/.github/workflows/audit-fix.yml@refs/tags/main"
      ],
      [
        "a branch that starts with the default's",
        "me/app/.github/workflows/audit-fix.yml@refs/heads/main2"
      ],
      ["a different workflow file", "me/app/.github/workflows/other.yml@refs/heads/main"],
      ["a workflow in another repo", "me/other/.github/workflows/audit-fix.yml@refs/heads/main"],
      [
        "a reusable workflow from elsewhere",
        "evil/shared/.github/workflows/audit-fix.yml@refs/heads/main"
      ],
      ["a nested workflow path", "me/app/.github/workflows/sub/audit-fix.yml@refs/heads/main"],
      ["no ref at all", "me/app/.github/workflows/audit-fix.yml"],
      ["nothing", ""]
    ])("rejects %s", (_name, jobWorkflowRef) => {
      const decision = decideRef({ job_workflow_ref: jobWorkflowRef }, "main");

      expect(decision).toEqual({
        kind: "reject",
        reason: "the job is not the pipeline file on the default branch"
      });
    });

    it("does not treat the default branch name as a pattern", () => {
      const ref = "me/app/.github/workflows/audit-fix.yml@refs/heads/main";

      const decision = decideRef({ job_workflow_ref: ref }, ".*");

      expect(decision.kind).toBe("reject");
    });
  });
});
