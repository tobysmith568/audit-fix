import { glob } from "astro/loaders";
import { defineCollection } from "astro:content";

// Made a change to this file? Run `bunx astro sync` to refresh the generated types.

// The repository's docs directory, as it is. It is the source of truth, so the pages here only dress it.
const docs = defineCollection({ loader: glob({ pattern: "*.md", base: "../../docs" }) });

export const collections = { docs };
