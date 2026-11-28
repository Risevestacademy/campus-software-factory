import { describe, expect, test } from "vitest";

import {
  collectCanaryRecords,
  type ActiveCanary,
  type CanaryGitHub,
} from "../../src/review/canary-run.js";
import type {
  PullRequestHistory,
  SuccessfulPullRequestRun,
} from "../../src/review/github-rest-adapter.js";

const canary: ActiveCanary = {
  githubRepository: "rise/campus-web",
  startsAt: "2026-10-25T09:00:00Z",
  review: {
    id: "campus-web",
    mode: "advisory",
    ciWorkflowName: "CI",
    targetBranches: ["dev", "main"],
    standardsPaths: ["AGENTS.md"],
    provider: { id: "claude", model: "claude-opus-5-5" },
    canaryStartsAt: "2026-10-25T09:00:00Z",
  },
};

const ciCompletedAt = "2026-10-25T10:00:00Z";
const beforeCi = "2026-10-25T09:30:00Z";
const afterCi = "2026-10-25T12:00:00Z";

const cleanCheck = {
  id: 1,
  status: "completed" as const,
  externalId: "factory-review:v1:clean:7",
  completedAt: "2026-10-25T10:03:00Z",
};

function run(
  headSha: string,
  completedAt: string,
  overrides: Partial<SuccessfulPullRequestRun> = {},
): SuccessfulPullRequestRun {
  return {
    headSha,
    headRepository: "rise/campus-web",
    pullRequestNumbers: [21],
    completedAt,
    ...overrides,
  };
}

function history(overrides: Partial<PullRequestHistory> = {}): PullRequestHistory {
  return { draft: false, baseRef: "dev", draftChanges: [], baseChanges: [], ...overrides };
}

function fakeGitHub(overrides: Partial<CanaryGitHub>): CanaryGitHub {
  return {
    listSuccessfulPullRequestRuns: async () => [],
    listFactoryCheckRuns: async () => [],
    listPullRequestLabels: async () => [],
    getPullRequestHistory: async () => history(),
    ...overrides,
  };
}

describe("collectCanaryRecords", () => {
  test("keeps one record per head, timed from its earliest run, with only completed factory checks", async () => {
    const github = fakeGitHub({
      listSuccessfulPullRequestRuns: async () => [
        run("sha-a", "2026-10-25T10:05:00Z"),
        run("sha-a", ciCompletedAt),
        run("sha-fork", ciCompletedAt, { headRepository: "outsider/campus-web" }),
        run("sha-unlinked", ciCompletedAt, { pullRequestNumbers: [] }),
      ],
      listFactoryCheckRuns: async () => [
        cleanCheck,
        {
          id: 2,
          status: "in_progress",
          externalId: "factory-review:v1:findings:8",
          completedAt: null,
        },
        {
          id: 3,
          status: "completed",
          externalId: "unrelated",
          completedAt: "2026-10-25T10:04:00Z",
        },
      ],
      listPullRequestLabels: async () => ["factory-review:valid"],
    });

    await expect(collectCanaryRecords(github, canary)).resolves.toEqual([
      {
        pullRequestNumber: 21,
        headSha: "sha-a",
        ciCompletedAt,
        checks: [{ outcome: "clean", completedAt: "2026-10-25T10:03:00Z" }],
        labels: ["factory-review:valid"],
      },
    ]);
  });

  const unreviewedCases: Array<[string, PullRequestHistory, boolean]> = [
    ["still draft", history({ draft: true }), false],
    [
      "draft at CI, ready later",
      history({ draftChanges: [{ at: afterCi, from: true }] }),
      false,
    ],
    [
      "draft at CI, ready, then draft again",
      history({
        draft: true,
        draftChanges: [
          { at: "2026-10-25T14:00:00Z", from: false },
          { at: afterCi, from: true },
        ],
      }),
      false,
    ],
    [
      "ready at CI, draft later",
      history({ draft: true, draftChanges: [{ at: afterCi, from: false }] }),
      true,
    ],
    ["ready before CI", history({ draftChanges: [{ at: beforeCi, from: true }] }), true],
    ["never draft, on dev", history(), true],
    ["untargeted base", history({ baseRef: "feat/chat-panel" }), false],
    [
      "retargeted to dev after CI",
      history({ baseChanges: [{ at: afterCi, from: "feat/chat-panel" }] }),
      false,
    ],
    [
      "retargeted to dev before CI",
      history({ baseChanges: [{ at: beforeCi, from: "feat/chat-panel" }] }),
      true,
    ],
    [
      "on dev at CI, retargeted later",
      history({ baseRef: "feat/chat-panel", baseChanges: [{ at: afterCi, from: "dev" }] }),
      true,
    ],
  ];

  test.each(unreviewedCases)(
    "head with no factory check, %s: counted = %s",
    async (_case, pullRequestHistory, counted) => {
      const github = fakeGitHub({
        listSuccessfulPullRequestRuns: async () => [run("sha-missed", ciCompletedAt)],
        getPullRequestHistory: async () => pullRequestHistory,
      });

      const records = await collectCanaryRecords(github, canary);

      expect(records.map((record) => record.headSha)).toEqual(counted ? ["sha-missed"] : []);
    },
  );

  test("keeps a reviewed head whatever its pull request's draft state and base", async () => {
    const github = fakeGitHub({
      listSuccessfulPullRequestRuns: async () => [run("sha-reviewed", ciCompletedAt)],
      listFactoryCheckRuns: async () => [cleanCheck],
      getPullRequestHistory: async () => history({ draft: true, baseRef: "feat/chat-panel" }),
    });

    const records = await collectCanaryRecords(github, canary);

    expect(records.map((record) => record.headSha)).toEqual(["sha-reviewed"]);
  });
});
