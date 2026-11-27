import { describe, expect, it } from "bun:test";
import { parse } from "yaml";
import type { Step } from "../package-managers/package-manager";
import { emitScalar, emitStep } from "./emit-yaml";

describe("emit-yaml", () => {
  const resolvePin = () => ({ sha: "a".repeat(40), version: "v1.2.3" });

  /** Emits the steps as a `steps:` sequence and parses them back, like a real workflow would be read. */
  const roundTrip = (steps: Step[]): unknown => {
    const lines = ["steps:"];
    for (const step of steps) {
      const emitted = emitStep(step, resolvePin);
      lines.push(...emitted.map(line => (line === "" ? "" : `  ${line}`)));
    }
    const text = lines.join("\n");
    const document = parse(text) as { steps: unknown };
    return document.steps;
  };

  const runMatcher = (run: string): RegExp => {
    const escaped = run.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${escaped}\\n?$`);
  };

  describe("emitStep", () => {
    it("writes every field a step can have, in a readable order", () => {
      const step: Step = {
        name: "Do the thing",
        id: "thing",
        if: "steps.other.outputs.changed == 'true'",
        uses: "actions/checkout",
        with: { "persist-credentials": false, path: "src" },
        run: "echo hi",
        env: { TOKEN: "${{ steps.token.outputs.token }}" },
        continueOnError: true
      };

      const lines = emitStep(step, resolvePin);

      expect(lines).toEqual([
        "- name: Do the thing",
        "  id: thing",
        "  if: steps.other.outputs.changed == 'true'",
        `  uses: actions/checkout@${"a".repeat(40)} # v1.2.3`,
        "  with:",
        "    persist-credentials: false",
        "    path: src",
        "  run: echo hi",
        "  env:",
        "    TOKEN: ${{ steps.token.outputs.token }}",
        "  continue-on-error: true"
      ]);
    });

    it("writes multi-line scripts as literal blocks, keeping blank lines and indentation", () => {
      const script = ["if true; then", "  echo yes", "", "  echo again", "fi"].join("\n");

      const lines = emitStep({ name: "Script", run: script }, resolvePin);

      expect(lines).toEqual([
        "- name: Script",
        "  run: |",
        "    if true; then",
        "      echo yes",
        "",
        "      echo again",
        "    fi"
      ]);
    });

    it("round-trips awkward values exactly", () => {
      const steps: Step[] = [
        { name: "Colon: in the name", run: "echo 'a: b' # not a comment" },
        { name: "true", run: "echo yes" },
        { name: "123", run: "0" },
        { name: "- leading dash", run: "echo $((1 + 2))" },
        { name: "Quotes \"double\" and 'single'", run: "echo \"$HOME\" && echo 'x'" },
        { name: "Unicode naïve café 🚀", run: "echo 日本語" },
        { name: "Multi\nline name", run: "a\nb\n\nc" },
        { name: "Expression", if: "needs.job.outputs.changed == 'true'", run: "x | y & z" },
        { name: "Backslash", run: "echo \\\\ \\n" },
        {
          name: "With values",
          uses: "actions/setup-node",
          with: { "node-version": "lts/*", n: "20" }
        },
        { name: "Env", run: "env", env: { A: "1", B: "two words", C: "has: colon" } }
      ];

      const parsed = roundTrip(steps);

      const expected = steps.map(step => {
        const entry: Record<string, unknown> = { name: step.name };
        if (step.if !== undefined) {
          entry["if"] = step.if;
        }
        if (step.uses !== undefined) {
          entry["uses"] = `${step.uses}@${"a".repeat(40)}`;
        }
        if (step.with !== undefined) {
          entry["with"] = step.with;
        }
        if (step.run !== undefined) {
          // A literal block always ends with a newline, which is immaterial to a shell script.
          const pattern = runMatcher(step.run);
          entry["run"] = expect.stringMatching(pattern);
        }
        if (step.env !== undefined) {
          entry["env"] = step.env;
        }
        return entry;
      });
      expect(parsed).toEqual(expected);
    });

    it("refuses a script that starts with an indented or blank line, which a block cannot express", () => {
      const indented = () => emitStep({ name: "Bad", run: "  indented\nnext" }, resolvePin);
      const blank = () => emitStep({ name: "Bad", run: "\nnext" }, resolvePin);

      expect(indented).toThrow("non-blank, unindented");
      expect(blank).toThrow("non-blank, unindented");
    });

    it("refuses a key it cannot write safely", () => {
      const step: Step = { name: "Bad", uses: "actions/checkout", with: { "bad key": "x" } };

      const emit = () => emitStep(step, resolvePin);

      expect(emit).toThrow('"bad key" is not a key');
    });
  });

  describe("emitScalar", () => {
    it("leaves ordinary text and expressions plain", () => {
      const scalars = ["Checkout", "bun install --frozen-lockfile", "${{ github.repository }}"];

      const emitted = scalars.map(scalar => emitScalar(scalar));

      expect(emitted).toEqual(scalars);
    });

    it("quotes anything YAML would read as something other than the string", () => {
      const quoted = [
        emitScalar("true"),
        emitScalar("123"),
        emitScalar("a: b"),
        emitScalar("# comment"),
        emitScalar(""),
        emitScalar("trailing ")
      ];

      expect(quoted).toEqual(['"true"', '"123"', '"a: b"', '"# comment"', '""', '"trailing "']);
    });
  });
});
