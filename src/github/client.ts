import { readFile } from "node:fs/promises";
import { GandalfError } from "../errors.js";
import { COMMENT_MARKER, isGandalfComment } from "./comment.js";

export interface PullRequestContext {
  owner: string;
  repo: string;
  pullNumber: number;
  title: string;
  headSha: string;
  diff: string;
}

interface GitHubPull {
  number: number;
  title: string;
  head: { sha: string };
}

interface GitHubComment {
  id: number;
  body?: string;
}

export class GitHubClient {
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly apiBase: string;

  constructor(token: string, fetchImpl: typeof fetch = fetch, apiBase = "https://api.github.com") {
    if (!token) {
      throw new GandalfError("GITHUB_TOKEN_MISSING", "GITHUB_TOKEN is required for live PR reviews.");
    }
    this.token = token;
    this.fetchImpl = fetchImpl;
    this.apiBase = apiBase.replace(/\/+$/, "");
  }

  async loadPullRequest(owner: string, repo: string, pullNumber: number): Promise<PullRequestContext> {
    const pull = await this.requestJson<GitHubPull>(
      `/repos/${owner}/${repo}/pulls/${pullNumber}`,
    );
    const diff = await this.requestText(`/repos/${owner}/${repo}/pulls/${pullNumber}`, {
      Accept: "application/vnd.github.diff",
    });

    return {
      owner,
      repo,
      pullNumber,
      title: pull.title,
      headSha: pull.head.sha,
      diff,
    };
  }

  async upsertReviewComment(
    owner: string,
    repo: string,
    pullNumber: number,
    body: string,
  ): Promise<{ id: number; updated: boolean }> {
    const comments = await this.requestJson<GitHubComment[]>(
      `/repos/${owner}/${repo}/issues/${pullNumber}/comments?per_page=100`,
    );
    const existing = comments.find((comment) => isGandalfComment(comment.body ?? ""));

    if (existing) {
      const updated = await this.requestJson<GitHubComment>(
        `/repos/${owner}/${repo}/issues/comments/${existing.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ body }),
        },
      );
      return { id: updated.id, updated: true };
    }

    const created = await this.requestJson<GitHubComment>(
      `/repos/${owner}/${repo}/issues/${pullNumber}/comments`,
      {
        method: "POST",
        body: JSON.stringify({ body }),
      },
    );
    return { id: created.id, updated: false };
  }

  private async requestJson<T>(pathname: string, init: RequestInit = {}): Promise<T> {
    const response = await this.request(pathname, {
      ...init,
      headers: {
        Accept: "application/vnd.github+json",
        ...(init.headers ?? {}),
      },
    });
    return (await response.json()) as T;
  }

  private async requestText(pathname: string, headers: Record<string, string>): Promise<string> {
    const response = await this.request(pathname, { headers });
    return response.text();
  }

  private async request(pathname: string, init: RequestInit): Promise<Response> {
    const response = await this.fetchImpl(`${this.apiBase}${pathname}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "gandalf-poc-2",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });

    if (!response.ok) {
      const detail = await response.text();
      throw new GandalfError(
        "GITHUB_API_ERROR",
        `GitHub API ${init.method ?? "GET"} ${pathname} failed (${response.status}): ${detail.slice(0, 400)}`,
      );
    }

    return response;
  }
}

export async function resolvePullRequestNumber(
  env: NodeJS.ProcessEnv = process.env,
): Promise<number | undefined> {
  if (env.PR_NUMBER && Number.isInteger(Number(env.PR_NUMBER))) {
    return Number(env.PR_NUMBER);
  }

  if (!env.GITHUB_EVENT_PATH) {
    return undefined;
  }

  const raw = await readFile(env.GITHUB_EVENT_PATH, "utf8");
  const event = JSON.parse(raw) as { pull_request?: { number?: number }; number?: number };
  return event.pull_request?.number ?? event.number;
}

export function parseRepository(repository: string | undefined): { owner: string; repo: string } {
  if (!repository || !repository.includes("/")) {
    throw new GandalfError(
      "GITHUB_REPOSITORY_MISSING",
      "GITHUB_REPOSITORY must be set as owner/repo.",
    );
  }
  const [owner, repo] = repository.split("/");
  if (!owner || !repo) {
    throw new GandalfError("GITHUB_REPOSITORY_MISSING", "GITHUB_REPOSITORY must be set as owner/repo.");
  }
  return { owner, repo };
}

export { COMMENT_MARKER };
