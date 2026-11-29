import { parse } from "yaml";
import { z } from "zod";

/*
 * The repo's own config file, which says which lockfiles audit-fix keeps clean. The file belongs to the repo's
 * people, so everything here is careful: a file we cannot read is reported and left alone, and keys we do not
 * know are left where they are.
 */

/** Where the config lives in every repo that uses audit-fix. */
export const repoConfigPath = ".audit-fix.yml";

export interface RepoConfig {
  /** Paths of the lockfiles to fix, as written in the file. */
  lockfiles: string[];
  /** Paths of lockfiles that audit-fix must never propose, as written in the file. */
  ignore: string[];
}

export type ParsedRepoConfig =
  { kind: "config"; config: RepoConfig } | { kind: "invalid"; reason: string };

const pathText = z.string();
const pathList = z.array(pathText).nullish();
const schema = z.looseObject({ lockfiles: pathList, ignore: pathList });

/** A missing file, an empty one and one with only comments all mean the same: nothing listed. */
export const parseRepoConfig = (text: string | null): ParsedRepoConfig => {
  if (text === null) {
    return { kind: "config", config: { lockfiles: [], ignore: [] } };
  }

  let document: unknown;
  try {
    document = parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      kind: "invalid",
      reason: `${repoConfigPath} is not valid YAML: ${firstLine(message)}`
    };
  }
  if (document === null || document === undefined) {
    return { kind: "config", config: { lockfiles: [], ignore: [] } };
  }

  const result = schema.safeParse(document);
  if (!result.success) {
    const problems = result.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`);
    return {
      kind: "invalid",
      reason: `${repoConfigPath} is not what audit-fix expects (${problems.join("; ")})`
    };
  }
  return {
    kind: "config",
    config: { lockfiles: result.data.lockfiles ?? [], ignore: result.data.ignore ?? [] }
  };
};

const firstLine = (text: string): string => {
  const [line = ""] = text.split("\n");
  return line;
};
