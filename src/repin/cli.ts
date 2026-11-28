import { GhApiRepinGitHub } from "./gh-api.ts";
import { loadRepositoryRegistry } from "./registry.ts";
import { repinRepository } from "./repin.ts";

try {
  const repositoryId = process.argv[2];
  if (repositoryId === undefined) {
    throw new Error("Usage: pnpm repin <repository-id>");
  }
  const repository = (await loadRepositoryRegistry()).find(
    (entry) => entry.id === repositoryId,
  );
  if (repository === undefined) {
    throw new Error(`Unknown repository id "${repositoryId}"`);
  }
  const result = await repinRepository(repository, new GhApiRepinGitHub());
  process.stdout.write(
    `Opened ${result.pullRequestUrl} for factory ${result.factorySha}\n`,
  );
} catch (error: unknown) {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
