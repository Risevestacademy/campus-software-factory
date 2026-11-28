import type { RepositoryPolicy } from "../policy/index.ts";
import {
  callerWorkflowPath,
  findFactoryPin,
  type RepinGitHubPort,
} from "./repin.ts";

// The action runs from its pinned factory checkout and loads only these paths.
// package.json alone is scripts; a dependency change also changes the lockfile.
const reviewPathPrefixes = [
  ".github/actions/factory-pr-review/",
  "policies/",
  "src/review/",
  "src/policy/",
  "src/schema/",
];
const reviewPathFiles = ["pnpm-lock.yaml", "tsconfig.json"];

export interface RepinCheckPort
  extends Pick<RepinGitHubPort, "getFactoryMainSha" | "getFile"> {
  listFactoryChangedFiles(base: string, head: string): Promise<string[]>;
}

export interface RepinStatus {
  repository: string;
  pinnedSha: string;
  factorySha: string;
  reviewPathChanges: string[];
  needsRepin: boolean;
}

export async function checkRepin(
  repository: RepositoryPolicy,
  github: RepinCheckPort,
): Promise<RepinStatus> {
  const [factorySha, workflow] = await Promise.all([
    github.getFactoryMainSha(),
    github.getFile(repository.github, callerWorkflowPath, "dev"),
  ]);
  const pinnedSha = findFactoryPin(workflow.content).sha;
  const reviewPathChanges =
    pinnedSha === factorySha
      ? []
      : (await github.listFactoryChangedFiles(pinnedSha, factorySha)).filter(
          isReviewPath,
        );
  return {
    repository: repository.id,
    pinnedSha,
    factorySha,
    reviewPathChanges,
    needsRepin: reviewPathChanges.length > 0,
  };
}

function isReviewPath(path: string): boolean {
  return (
    reviewPathFiles.includes(path) ||
    reviewPathPrefixes.some((prefix) => path.startsWith(prefix))
  );
}
