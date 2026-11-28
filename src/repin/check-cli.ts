import { checkRepin } from "./check.ts";
import { GhApiRepinGitHub } from "./gh-api.ts";
import { loadRepositoryRegistry } from "./registry.ts";

try {
  const github = new GhApiRepinGitHub();
  const statuses = await Promise.all(
    (await loadRepositoryRegistry()).map((repository) => checkRepin(repository, github)),
  );
  process.stdout.write(`${JSON.stringify(statuses, null, 2)}\n`);
  process.exitCode = statuses.some((status) => status.needsRepin) ? 1 : 0;
} catch (error: unknown) {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
