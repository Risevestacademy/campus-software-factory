import { readFile } from "node:fs/promises";

import { parse as parseYaml } from "yaml";

import type { RepositoryPolicy } from "../policy/index.ts";
import { validateRepositoryRegistry } from "../policy/schema.ts";

export async function loadRepositoryRegistry(): Promise<RepositoryPolicy[]> {
  const source = await readFile(
    new URL("../../policies/repo-registry.yaml", import.meta.url),
    "utf8",
  );
  return validateRepositoryRegistry(parseYaml(source) as unknown).repositories;
}
