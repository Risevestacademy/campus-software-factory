import { checkRunName, type CheckRunReport } from "./check-run.ts";
import type { ChangedFile } from "./contracts.ts";
import type {
  FactoryCheckRun,
  GitHubReviewPort,
  PullRequest,
  WorkflowRun,
} from "./execution.ts";

const checkRunsAppSlug = "github-actions";

export interface SuccessfulPullRequestRun {
  headSha: string;
  headRepository: string;
  pullRequestNumbers: number[];
  completedAt: string;
}

export interface FieldChange<T> {
  at: string;
  from: T;
}

export interface PullRequestHistory {
  draft: boolean;
  baseRef: string;
  draftChanges: FieldChange<boolean>[];
  baseChanges: FieldChange<string>[];
}

// REST issue events record a base change without its refs; GraphQL keeps them.
const pullRequestHistoryQuery = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      isDraft
      baseRefName
      timelineItems(
        first: 100
        itemTypes: [
          READY_FOR_REVIEW_EVENT
          CONVERT_TO_DRAFT_EVENT
          BASE_REF_CHANGED_EVENT
          AUTOMATIC_BASE_CHANGE_SUCCEEDED_EVENT
        ]
      ) {
        pageInfo { hasNextPage }
        nodes {
          __typename
          ... on ReadyForReviewEvent { createdAt }
          ... on ConvertToDraftEvent { createdAt }
          ... on BaseRefChangedEvent { createdAt previousRefName }
          ... on AutomaticBaseChangeSucceededEvent { createdAt oldBase }
        }
      }
    }
  }
}`;

interface GitHubRestAdapterOptions {
  apiUrl: string;
  token: string;
  fetcher?: typeof fetch;
}

export class GitHubRestAdapter implements GitHubReviewPort {
  private readonly apiUrl: string;
  private readonly token: string;
  private readonly fetcher: typeof fetch;

  constructor(options: GitHubRestAdapterOptions) {
    this.apiUrl = options.apiUrl.replace(/\/$/, "");
    this.token = options.token;
    this.fetcher = options.fetcher ?? fetch;
  }

  async getWorkflowRun(
    repository: string,
    workflowRunId: number,
  ): Promise<WorkflowRun> {
    const value = requireObject(
      await this.request(`/repos/${repository}/actions/runs/${workflowRunId}`),
      "workflow run",
    );
    const headRepository = requireObject(
      value.head_repository,
      "workflow head repository",
    );
    return {
      name: requireString(value.name, "workflow name"),
      conclusion:
        value.conclusion === null
          ? ""
          : requireString(value.conclusion, "workflow conclusion"),
      event: requireString(value.event, "workflow event"),
      headSha: requireString(value.head_sha, "workflow head SHA"),
      headRepository: requireString(
        headRepository.full_name,
        "workflow head repository name",
      ),
      pullRequestNumbers: requireArray(value.pull_requests, "workflow pull requests").map(
        (entry) =>
          requireNumber(
            requireObject(entry, "workflow pull request").number,
            "workflow pull request number",
          ),
      ),
    };
  }

  async getPullRequest(
    repository: string,
    pullRequestNumber: number,
  ): Promise<PullRequest> {
    const value = requireObject(
      await this.request(`/repos/${repository}/pulls/${pullRequestNumber}`),
      "pull request",
    );
    const head = requireObject(value.head, "pull request head");
    const base = requireObject(value.base, "pull request base");
    const headRepository = requireObject(head.repo, "pull request head repository");
    return {
      number: requireNumber(value.number, "pull request number"),
      state: requireString(value.state, "pull request state"),
      draft: requireBoolean(value.draft, "pull request draft state"),
      baseRef: requireString(base.ref, "pull request base ref"),
      baseSha: requireString(base.sha, "pull request base SHA"),
      headSha: requireString(head.sha, "pull request head SHA"),
      headRepository: requireString(
        headRepository.full_name,
        "pull request head repository name",
      ),
      body: value.body === null ? "" : requireString(value.body, "pull request body", true),
    };
  }

  async listPullRequestFiles(
    repository: string,
    pullRequestNumber: number,
  ): Promise<ChangedFile[]> {
    const pages = await this.paginate(
      `/repos/${repository}/pulls/${pullRequestNumber}/files?per_page=100`,
    );
    return pages.flatMap((page) =>
      requireArray(page, "pull request file page").map((value) => {
        const file = requireObject(value, "pull request file");
        return {
          path: requireString(file.filename, "pull request file name"),
          patch: typeof file.patch === "string" ? file.patch : null,
          additions: requireNonNegativeInteger(
            file.additions,
            "pull request file additions",
          ),
          deletions: requireNonNegativeInteger(
            file.deletions,
            "pull request file deletions",
          ),
        };
      }),
    );
  }

  async listFactoryCheckRuns(
    repository: string,
    headSha: string,
  ): Promise<FactoryCheckRun[]> {
    const pages = await this.paginate(
      `/repos/${repository}/commits/${headSha}/check-runs?check_name=${encodeURIComponent(checkRunName)}&filter=all&per_page=100`,
    );
    return pages.flatMap((page) =>
      requireArray(requireObject(page, "check run page").check_runs, "check runs").flatMap(
        (value) => {
          const checkRun = requireObject(value, "check run");
          const app = requireObject(checkRun.app, "check run app");
          if (app.slug !== checkRunsAppSlug) {
            return [];
          }
          return [
            {
              id: requireNumber(checkRun.id, "check run id"),
              status: requireCheckStatus(checkRun.status),
              externalId:
                typeof checkRun.external_id === "string" ? checkRun.external_id : null,
              completedAt:
                typeof checkRun.completed_at === "string" ? checkRun.completed_at : null,
            },
          ];
        },
      ),
    );
  }

  async listSuccessfulPullRequestRuns(
    repository: string,
    workflowName: string,
    since: string,
  ): Promise<SuccessfulPullRequestRun[]> {
    const pages = await this.paginate(
      `/repos/${repository}/actions/runs?event=pull_request&status=success&created=${encodeURIComponent(`>=${since}`)}&per_page=100`,
    );
    const runs = pages.flatMap((page) =>
      requireArray(requireObject(page, "workflow run page").workflow_runs, "workflow runs")
        .map((value) => requireObject(value, "workflow run"))
        .filter((run) => run.name === workflowName),
    );
    return Promise.all(
      runs.map(async (run) => {
        const headSha = requireString(run.head_sha, "workflow head SHA");
        const headRepository = requireString(
          requireObject(run.head_repository, "workflow head repository").full_name,
          "workflow head repository name",
        );
        return {
          headSha,
          headRepository,
          pullRequestNumbers: await this.runPullRequestNumbers(
            repository,
            run,
            headSha,
            headRepository,
          ),
          completedAt: await this.firstSuccessfulAttemptCompletedAt(repository, run),
        };
      }),
    );
  }

  // GitHub empties a run's pull_requests once its head branch is deleted,
  // the usual state of a merged pull request. Stacked pull requests share
  // commits, so only the one whose head is the run's branch owns the run.
  private async runPullRequestNumbers(
    repository: string,
    run: Record<string, unknown>,
    headSha: string,
    headRepository: string,
  ): Promise<number[]> {
    const listed = requireArray(run.pull_requests, "workflow pull requests").map((entry) =>
      requireNumber(
        requireObject(entry, "workflow pull request").number,
        "workflow pull request number",
      ),
    );
    if (listed.length > 0 || headRepository !== repository) {
      return listed;
    }
    const headBranch = requireString(run.head_branch, "workflow head branch");
    const pages = await this.paginate(
      `/repos/${repository}/commits/${headSha}/pulls?per_page=100`,
    );
    return pages
      .flatMap((page) => requireArray(page, "commit pull request page"))
      .map((value) => requireObject(value, "commit pull request"))
      .filter((pullRequest) => {
        const head = requireObject(pullRequest.head, "commit pull request head");
        const headRepo = head.repo;
        return (
          head.ref === headBranch &&
          typeof headRepo === "object" &&
          headRepo !== null &&
          (headRepo as Record<string, unknown>).full_name === headRepository
        );
      })
      .map((pullRequest) =>
        requireNumber(pullRequest.number, "commit pull request number"),
      );
  }

  // A listed run shows its latest attempt, and a rerun moves its updated_at.
  // The review was triggered by the first attempt that succeeded.
  private async firstSuccessfulAttemptCompletedAt(
    repository: string,
    run: Record<string, unknown>,
  ): Promise<string> {
    const latestAttempt = requireNumber(run.run_attempt, "workflow run attempt");
    const runId = requireNumber(run.id, "workflow run ID");
    for (let attempt = 1; attempt < latestAttempt; attempt += 1) {
      const earlier = requireObject(
        await this.request(`/repos/${repository}/actions/runs/${runId}/attempts/${attempt}`),
        "workflow run attempt",
      );
      if (earlier.conclusion === "success") {
        return requireString(earlier.updated_at, "workflow attempt completion time");
      }
    }
    return requireString(run.updated_at, "workflow completion time");
  }

  async listPullRequestLabels(
    repository: string,
    pullRequestNumber: number,
  ): Promise<string[]> {
    const pages = await this.paginate(
      `/repos/${repository}/issues/${pullRequestNumber}/labels?per_page=100`,
    );
    return pages.flatMap((page) =>
      requireArray(page, "label page").map((value) =>
        requireString(requireObject(value, "label").name, "label name"),
      ),
    );
  }

  async getPullRequestHistory(
    repository: string,
    pullRequestNumber: number,
  ): Promise<PullRequestHistory> {
    const [owner, name] = repository.split("/");
    const response = requireObject(
      await this.request("/graphql", {
        method: "POST",
        body: JSON.stringify({
          query: pullRequestHistoryQuery,
          variables: { owner, name, number: pullRequestNumber },
        }),
      }),
      "GraphQL response",
    );
    if (response.errors !== undefined) {
      throw new Error(
        `GitHub GraphQL errors for ${repository}#${pullRequestNumber}: ${JSON.stringify(response.errors)}`,
      );
    }
    const pullRequest = requireObject(
      requireObject(requireObject(response.data, "GraphQL data").repository, "GraphQL repository")
        .pullRequest,
      "GraphQL pull request",
    );
    const timeline = requireObject(pullRequest.timelineItems, "pull request timeline");
    const pageInfo = requireObject(timeline.pageInfo, "pull request timeline page info");
    if (requireBoolean(pageInfo.hasNextPage, "pull request timeline next page")) {
      throw new Error(
        `${repository}#${pullRequestNumber} has more than 100 draft and base changes`,
      );
    }
    const events = requireArray(timeline.nodes, "pull request timeline events").map((value) =>
      requireObject(value, "pull request timeline event"),
    );
    return {
      draft: requireBoolean(pullRequest.isDraft, "pull request draft state"),
      baseRef: requireString(pullRequest.baseRefName, "pull request base ref"),
      draftChanges: events.flatMap(draftChange),
      baseChanges: events.flatMap(baseChange),
    };
  }

  async startCheckRun(
    repository: string,
    headSha: string,
    externalId: string,
  ): Promise<number> {
    const created = requireObject(
      await this.request(`/repos/${repository}/check-runs`, {
        method: "POST",
        body: JSON.stringify({
          name: checkRunName,
          head_sha: headSha,
          status: "in_progress",
          external_id: externalId,
          output: {
            title: "Review in progress",
            summary: "The factory reviewer is checking this head SHA.",
          },
        }),
      }),
      "created check run",
    );
    return requireNumber(created.id, "created check run id");
  }

  async publishCheckRun(
    repository: string,
    headSha: string,
    report: CheckRunReport,
  ): Promise<void> {
    await this.request(`/repos/${repository}/check-runs`, {
      method: "POST",
      body: JSON.stringify({ name: report.name, head_sha: headSha, ...completedBody(report) }),
    });
  }

  async completeCheckRun(
    repository: string,
    checkRunId: number,
    report: CheckRunReport,
  ): Promise<void> {
    await this.request(`/repos/${repository}/check-runs/${checkRunId}`, {
      method: "PATCH",
      body: JSON.stringify(completedBody(report)),
    });
  }

  private async paginate(path: string): Promise<unknown[]> {
    const pages: unknown[] = [];
    let nextUrl: string | null = `${this.apiUrl}${path}`;
    while (nextUrl !== null) {
      const response = await this.fetch(nextUrl);
      pages.push(await readJson(response));
      nextUrl = nextLink(response.headers.get("link"));
    }
    return pages;
  }

  private async request(path: string, init: RequestInit = {}): Promise<unknown> {
    return readJson(await this.fetch(`${this.apiUrl}${path}`, init));
  }

  private async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/vnd.github+json");
    headers.set("Authorization", `Bearer ${this.token}`);
    headers.set("Content-Type", "application/json");
    headers.set("X-GitHub-Api-Version", "2022-11-28");
    const response = await this.fetcher(url, {
      ...init,
      headers,
    });
    if (!response.ok) {
      throw new Error(
        `GitHub API ${response.status} ${response.statusText} for ${url}`,
      );
    }
    return response;
  }
}

function draftChange(event: Record<string, unknown>): FieldChange<boolean>[] {
  switch (event.__typename) {
    case "ReadyForReviewEvent":
      return [{ at: eventTime(event), from: true }];
    case "ConvertToDraftEvent":
      return [{ at: eventTime(event), from: false }];
    default:
      return [];
  }
}

function baseChange(event: Record<string, unknown>): FieldChange<string>[] {
  switch (event.__typename) {
    case "BaseRefChangedEvent":
      return [
        { at: eventTime(event), from: requireString(event.previousRefName, "previous base ref") },
      ];
    case "AutomaticBaseChangeSucceededEvent":
      return [
        { at: eventTime(event), from: requireString(event.oldBase, "previous base ref") },
      ];
    default:
      return [];
  }
}

function eventTime(event: Record<string, unknown>): string {
  return requireString(event.createdAt, "pull request timeline event time");
}

function completedBody(report: CheckRunReport) {
  return {
    status: "completed",
    conclusion: report.conclusion,
    external_id: report.externalId,
    output: {
      title: report.title,
      summary: report.summary,
      annotations: report.annotations.map((annotation) => ({
        path: annotation.path,
        start_line: annotation.startLine,
        end_line: annotation.endLine,
        annotation_level: annotation.annotationLevel,
        title: annotation.title,
        message: annotation.message,
      })),
    },
  };
}

// GitHub also reports waiting, requested, and pending; only completion matters here.
function requireCheckStatus(value: unknown): FactoryCheckRun["status"] {
  const status = requireString(value, "check run status");
  if (status === "completed" || status === "queued") {
    return status;
  }
  return "in_progress";
}

function nextLink(header: string | null): string | null {
  if (header === null) {
    return null;
  }
  for (const part of header.split(",")) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match?.[1] !== undefined) {
      return match[1];
    }
  }
  return null;
}

async function readJson(response: Response): Promise<unknown> {
  return response.status === 204 ? null : (response.json() as Promise<unknown>);
}

function requireObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requireArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array`);
  }
  return value;
}

function requireString(value: unknown, label: string, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && value.length === 0)) {
    throw new Error(`${label} must be a string`);
  }
  return value;
}

function requireNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${label} must be an integer`);
  }
  return value;
}

function requireNonNegativeInteger(value: unknown, label: string): number {
  const number = requireNumber(value, label);
  if (number < 0) {
    throw new Error(`${label} must not be negative`);
  }
  return number;
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`${label} must be a boolean`);
  }
  return value;
}
