import recommended from "@tobysmith568/eslint-config";
import astro from "@tobysmith568/eslint-config/astro";
import node from "@tobysmith568/eslint-config/node";
import playwright from "@tobysmith568/eslint-config/playwright";
import prettier from "@tobysmith568/eslint-config/prettier";
import test from "@tobysmith568/eslint-config/test";
import tsParser from "@typescript-eslint/parser";
import { defineConfig } from "eslint/config";

export default defineConfig([
  {
    ignores: ["dist/**", ".astro/**", "node_modules/**", "test-results/**", "playwright-report/**"]
  },
  recommended,
  astro,

  // The parser for .astro files hands the TypeScript in them to this one.
  { files: ["**/*.astro"], languageOptions: { parserOptions: { parser: tsParser } } },

  // This rule needs type information, which the parser for .astro files does not provide.
  { files: ["**/*.astro"], rules: { "@typescript-eslint/naming-convention": "off" } },
  { files: ["**/*.test.ts"], extends: [test] },
  { files: ["e2e/**/*.ts", "smoke/**/*.ts"], extends: [playwright] },
  { files: ["scripts/**/*.ts", "*.config.ts", "eslint.config.js"], extends: [node] },
  prettier
]);
