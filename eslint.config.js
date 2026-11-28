import recommended from "@tobysmith568/eslint-config";
import node from "@tobysmith568/eslint-config/node";
import prettier from "@tobysmith568/eslint-config/prettier";
import test from "@tobysmith568/eslint-config/test";
import { defineConfig } from "eslint/config";

/** Files that exist only to support tests, and so may use Node and Bun APIs. */
const testSupportFiles = [
  "src/**/*.test.ts",
  "src/**/fake-*.ts",
  "src/**/*contract.ts",
  "src/testing/**/*.ts",
  "src/**/run-workflow-steps.ts"
];

export default defineConfig([
  { ignores: ["_scratch/**", ".wrangler/**", "node_modules/**"] },
  recommended,

  // Everything under src/ is bundled for workerd (Cloudflare Workers), so it
  // must not reach for Node or Bun APIs. Failing here is cheaper than failing at deploy time.
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(node:.*|bun|bun:.*)$",
              message:
                "src/ runs on workerd. Use Web-standard APIs, or move this into a test support file."
            }
          ]
        }
      ],
      "no-restricted-globals": [
        "error",
        { name: "Bun", message: "src/ runs on workerd, not Bun." },
        { name: "process", message: "src/ runs on workerd. Read config from env." },
        { name: "Buffer", message: "Use TextEncoder, TextDecoder and Uint8Array." }
      ]
    }
  },
  {
    files: testSupportFiles,
    rules: { "no-restricted-imports": "off", "no-restricted-globals": "off" }
  },

  // package-managers/ only describes steps as plain data. It must stay
  // dependency-free so it can be used anywhere without installing anything.
  {
    files: ["src/package-managers/**/*.ts"],
    ignores: ["src/package-managers/**/*.test.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(?!\\./)",
              message:
                "package-managers/ may only import from within its own directory (no packages, no other modules)."
            }
          ]
        }
      ]
    }
  },

  // Pure decision modules take plain data and return plain data. They may
  // import types from ports, but never ports, adapters or libraries with IO.
  {
    files: [
      "src/**/decide-*.ts",
      "src/**/check-claims.ts",
      "src/**/choose-merge-method.ts",
      "src/workflow/render-workflow.ts",
      "src/workflow/normalise-workflow.ts",
      "src/workflow/emit-yaml.ts"
    ],
    ignores: ["src/**/*.test.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "**/github/**",
                "**/platform/**",
                "**/webhooks/**",
                "**/broker/oidc*",
                "**/testing/**",
                "hono",
                "jose"
              ],
              allowTypeImports: true,
              message:
                "Pure decision modules must not import ports or adapters as values. Import types only."
            }
          ]
        }
      ]
    }
  },

  { files: ["**/*.test.ts"], extends: [test] },
  { files: ["scripts/**/*.ts", "eslint.config.js"], extends: [node] },
  prettier,

  // House code style. These come after the Prettier config because it would otherwise switch `curly` off.
  {
    files: ["**/*.ts", "eslint.config.js"],
    rules: {
      // Arrow functions bound to a const, never `function` declarations.
      "func-style": ["error", "expression"],
      // Always braces around if/else bodies.
      curly: ["error", "all"],
      // No SHOUTY_SNAKE_CASE for constants.
      "@typescript-eslint/naming-convention": [
        "error",
        {
          selector: "variable",
          modifiers: ["const"],
          format: ["camelCase", "PascalCase"],
          leadingUnderscore: "allow"
        }
      ],
      // Name an intermediate value instead of nesting a call inside another call's arguments.
      "no-restricted-syntax": [
        "error",
        {
          selector: ":matches(CallExpression, NewExpression) > CallExpression.arguments",
          message: "Assign the inner call's result to a well-named variable first."
        },
        {
          selector:
            ":matches(CallExpression, NewExpression) > AwaitExpression.arguments > CallExpression",
          message: "Assign the awaited result to a well-named variable first."
        }
      ]
    }
  }
]);
