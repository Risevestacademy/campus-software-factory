import { describe, expect, test } from "vitest";

import type { RepositoryPolicy } from "../../src/policy/index.js";
import { checkRepin, type RepinCheckPort } from "../../src/repin/check.js";

const pinnedSha = "a".repeat(40);
const factorySha = "b".repeat(40);
const repository: RepositoryPolicy = {
  id: "campus-web",
  github: "Risevestacademy/campus-web",
  ownerTeam: "Risevestacademy/campus",
  workflow: "web",
};

function fakeGitHub(
  currentSha: string,
  changedFiles: () => Promise<string[]>,
): RepinCheckPort {
  return {
    getFactoryMainSha: async () => currentSha,
    getFile: async () => ({
      content: `jobs:
  review:
    steps:
      - uses: Risevestacademy/campus-software-factory/.github/actions/factory-pr-review@${pinnedSha}
`,
      sha: "workflow-blob",
    }),
    listFactoryChangedFiles: changedFiles,
  };
}

describe("checkRepin", () => {
  test.each([
    [
      "review-path files changed",
      [
        "README.md",
        ".github/actions/factory-pr-review/action.yml",
        "src/review/prompt.ts",
        "src/reviewer-notes.md",
        "tests/review/prompt.test.ts",
        "src/drift/index.ts",
        "package.json",
        "pnpm-lock.yaml",
      ],
      [".github/actions/factory-pr-review/action.yml", "src/review/prompt.ts", "pnpm-lock.yaml"],
    ],
    [
      "only docs, tests, evals and other services changed",
      ["README.md", "tests/repin/check.test.ts", "evals/cases/clean.json", "src/metrics/index.ts"],
      [],
    ],
  ])("%s", async (_case, changedFiles, reviewPathChanges) => {
    const status = await checkRepin(
      repository,
      fakeGitHub(factorySha, async () => changedFiles),
    );

    expect(status).toEqual({
      repository: "campus-web",
      pinnedSha,
      factorySha,
      reviewPathChanges,
      needsRepin: reviewPathChanges.length > 0,
    });
  });

  test("a pin already at factory main needs no comparison", async () => {
    const status = await checkRepin(
      repository,
      fakeGitHub(pinnedSha, () => Promise.reject(new Error("compare must not run"))),
    );

    expect(status.needsRepin).toBe(false);
  });
});
