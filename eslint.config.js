import recommended from "@tobysmith568/eslint-config";
import node from "@tobysmith568/eslint-config/node";
import prettier from "@tobysmith568/eslint-config/prettier";
import test from "@tobysmith568/eslint-config/test";
import { defineConfig } from "eslint/config";

export default defineConfig([
  { ignores: ["_scratch/**", "apps/**", "node_modules/**"] },
  recommended,

  { files: ["**/*.test.ts"], extends: [test] },
  { files: ["scripts/**/*.ts", "eslint.config.js"], extends: [node] },
  prettier
]);
