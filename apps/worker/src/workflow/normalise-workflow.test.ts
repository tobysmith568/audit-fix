import { describe, expect, it } from "bun:test";
import { format } from "prettier";
import { parse, stringify } from "yaml";
import { bun } from "../package-managers/bun";
import { npm } from "../package-managers/npm";
import { normaliseWorkflow, WorkflowParseError } from "./normalise-workflow";
import { renderWorkflow } from "./render-workflow";

describe("normaliseWorkflow", () => {
  const settings = { brokerUrl: "https://audit-fix.example.workers.dev", cron: "17 6 * * 1-5" };
  const original = renderWorkflow([bun, npm], settings);
  const expected = normaliseWorkflow(original);

  describe("things that must not count as a difference", () => {
    it("treats identical text as equal", () => {
      const first = normaliseWorkflow(original);
      const second = normaliseWorkflow(original);

      expect(first).toBe(second);
    });

    it("ignores how a formatter laid the file out", async () => {
      const styles = [
        { tabWidth: 4 },
        { singleQuote: true },
        { printWidth: 30 },
        { proseWrap: "always" as const },
        { tabWidth: 8, singleQuote: true, printWidth: 120 }
      ];

      for (const style of styles) {
        const reformatted = await format(original, { parser: "yaml", ...style });

        const normalised = normaliseWorkflow(reformatted);
        expect(normalised).toBe(expected);
      }
    });

    it("ignores comments, including the version comments next to pinned actions", () => {
      const withoutComments = original.replace(/ # v\d+\.\d+\.\d+/g, "").replace(/^# .*\n/gm, "");
      const withMore = `# a new note\n${original.replace("jobs:", "# jobs below\njobs:")}\n# trailing\n`;

      const stripped = normaliseWorkflow(withoutComments);
      const extra = normaliseWorkflow(withMore);

      expect(stripped).toBe(expected);
      expect(extra).toBe(expected);
    });

    it("ignores the order of keys within a mapping", () => {
      const document = parse(original) as unknown;
      const reorderedDocument = reverseKeys(document);
      const reversed = stringify(reorderedDocument);

      const normalised = normaliseWorkflow(reversed);

      expect(normalised).toBe(expected);
    });

    it("ignores the version an action is pinned to, as a dependency bot would change it", () => {
      const bumped = original.replace(
        /@[0-9a-f]{40} # v[\d.]+/g,
        "@" + "b".repeat(40) + " # v9.9.9"
      );
      const tagged = original.replace(/@[0-9a-f]{40} # v[\d.]+/g, "@v9");

      const bumpedNormalised = normaliseWorkflow(bumped);
      const taggedNormalised = normaliseWorkflow(tagged);

      expect(bumpedNormalised).toBe(expected);
      expect(taggedNormalised).toBe(expected);
    });
  });

  describe("things that must count as a difference", () => {
    const differs = (changed: string) => {
      expect(changed).not.toBe(original);
      return normaliseWorkflow(changed) !== normaliseWorkflow(original);
    };

    it("notices a changed command", () => {
      const changed = original.replace("bun audit fix", "bun audit fix --latest");

      const isDifferent = differs(changed);

      expect(isDifferent).toBe(true);
    });

    it("notices a changed schedule", () => {
      const changed = original.replace("17 6 * * 1-5", "17 6 * * *");

      const isDifferent = differs(changed);

      expect(isDifferent).toBe(true);
    });

    it("notices a changed permission", () => {
      const changed = original.replace("id-token: write", "id-token: read");

      const isDifferent = differs(changed);

      expect(isDifferent).toBe(true);
    });

    it("notices a changed broker address", () => {
      const changed = original.replace(/audit-fix\.example\.workers\.dev/g, "evil.example.com");

      const isDifferent = differs(changed);

      expect(isDifferent).toBe(true);
    });

    it("notices an action being swapped for a different one", () => {
      const changed = original.replace("actions/checkout@", "evil/checkout@");

      const isDifferent = differs(changed);

      expect(isDifferent).toBe(true);
    });

    it("notices a removed continue-on-error", () => {
      const changed = original.replace("        continue-on-error: true\n", "");

      const isDifferent = differs(changed);

      expect(isDifferent).toBe(true);
    });

    it("notices a changed condition", () => {
      const changed = original.replace("if: steps.diff.outputs.changed == 'true'", "if: always()");

      const isDifferent = differs(changed);

      expect(isDifferent).toBe(true);
    });

    it("notices a renamed job", () => {
      const changed = original.replace(/bun-fix/g, "bun-repair");

      const isDifferent = differs(changed);

      expect(isDifferent).toBe(true);
    });

    it("notices an added step", () => {
      const changed = original.replace(
        "      - name: Install dependencies\n        run: bun install",
        "      - name: Extra\n        run: echo hi\n\n      - name: Install dependencies\n        run: bun install"
      );

      const isDifferent = differs(changed);

      expect(isDifferent).toBe(true);
    });

    it("notices steps being reordered", () => {
      const document = parse(original) as { jobs: Record<string, { steps: unknown[] }> };
      document.jobs["bun-fix"]?.steps.reverse();
      const changed = stringify(document);

      const isDifferent = differs(changed);

      expect(isDifferent).toBe(true);
    });

    it("does not mistake an @ in a command for an action version", () => {
      const changed = original.replace("echo", "echo");
      const withAt = original.replace("bun audit fix\n", "bun audit fix user@host\n");

      const unchanged = normaliseWorkflow(changed);
      const isDifferent = differs(withAt);

      expect(unchanged).toBe(expected);
      expect(isDifferent).toBe(true);
    });
  });

  describe("uses values that are not remote actions", () => {
    it("leaves local actions and docker images untouched", () => {
      const text = [
        "jobs:",
        "  a:",
        "    steps:",
        "      - uses: ./.github/actions/setup",
        "      - uses: docker://alpine:3.19",
        "      - uses: owner/repo/path/to/action@v1"
      ].join("\n");

      const normalised = normaliseWorkflow(text);

      const document = JSON.parse(normalised) as { jobs: { a: { steps: { uses: string }[] } } };
      const uses = document.jobs.a.steps.map(step => step.uses);
      expect(uses).toEqual([
        "./.github/actions/setup",
        "docker://alpine:3.19",
        "owner/repo/path/to/action"
      ]);
    });
  });

  describe("text that is not a workflow", () => {
    it("rejects invalid YAML", () => {
      const normalise = () => normaliseWorkflow("jobs: [unclosed");

      expect(normalise).toThrow(WorkflowParseError);
    });

    it("rejects duplicate keys, which GitHub would also refuse", () => {
      const normalise = () => normaliseWorkflow("name: a\nname: b\n");

      expect(normalise).toThrow(WorkflowParseError);
    });
  });
});

const reverseKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(reverseKeys);
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).reverse();
    const reversed = entries.map(([key, inner]) => [key, reverseKeys(inner)]);
    return Object.fromEntries(reversed);
  }
  return value;
};
