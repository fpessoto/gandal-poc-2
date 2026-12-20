import { readFile } from "node:fs/promises";
import { GitHubApiError, GandalfError } from "../errors.js";
import { COMMENT_MARKER, isGandalfComment } from "./comment.js";
import { isGandalfFindingComment } from "./inline-comment.js";
import type { ReviewCommentPayload } from "./prepare-review.js";

export interface PullRequestContext {
  owner: string;
  repo: string;
  pullNumber: number;
  title: string;
  headSha: string;
  diff: string;
}

export type ReviewEvent = "APPROVE" | "COMMENT" | "REQUEST_CHANGES";

export interface SubmitReviewInput {
  owner: string;
  repo: string;
  pullNumber: number;
  commitId: string;
  event: ReviewEvent;
  body: string;
  comments: ReviewCommentPayload[];
  fallbackBody: string;
}

export interface SubmitReviewResult {
  id: number;
  event: ReviewEvent;
  commentsPosted: boolean;
  eventDowngraded: boolean;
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

interface GitHubReview {
  id: number;
  body?: string;
  state?: string;
  user?: { login?: string };
}

interface GitHubReviewComment {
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

  async submitPullRequestReview(input: SubmitReviewInput): Promise<SubmitReviewResult> {
    await this.cleanupPreviousGandalfReviews(input.owner, input.repo, input.pullNumber);
    await this.neutralizeLegacyIssueComment(input.owner, input.repo, input.pullNumber);

    const attempts: Array<{ event: ReviewEvent; body: string; comments: ReviewCommentPayload[] }> = [
      { event: input.event, body: input.body, comments: input.comments },
    ];

    if (input.event !== "COMMENT") {
      attempts.push({
        event: "COMMENT",
        body: withDowngradeNote(input.body),
        comments: input.comments,
      });
    }

    if (input.comments.length > 0) {
      attempts.push({
        event: input.event === "COMMENT" ? "COMMENT" : input.event,
        body: input.fallbackBody,
        comments: [],
      });
      if (input.event !== "COMMENT") {
        attempts.push({
          event: "COMMENT",
          body: withDowngradeNote(input.fallbackBody),
          comments: [],
        });
      }
    }

    let lastError: unknown;
    for (const attempt of attempts) {
      try {
        const created = await this.requestJson<GitHubReview>(
          `/repos/${input.owner}/${input.repo}/pulls/${input.pullNumber}/reviews`,
          {
            method: "POST",
            body: JSON.stringify({
              commit_id: input.commitId,
              body: attempt.body,
              event: attempt.event,
              comments: attempt.comments,
            }),
          },
        );
        return {
          id: created.id,
          event: attempt.event,
          commentsPosted: attempt.comments.length > 0,
          eventDowngraded: attempt.event !== input.event,
        };
      } catch (error) {
        lastError = error;
        if (!isRetryableReviewError(error)) {
          throw error;
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new GandalfError("GITHUB_API_ERROR", "GitHub rejected the pull request review.");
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

  private async cleanupPreviousGandalfReviews(
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<void> {
    try {
      const comments = await this.requestJson<GitHubReviewComment[]>(
        `/repos/${owner}/${repo}/pulls/${pullNumber}/comments?per_page=100`,
      );
      for (const comment of comments) {
        if (!isGandalfFindingComment(comment.body ?? "") && !isGandalfComment(comment.body ?? "")) {
          continue;
        }
        await this.requestIgnoreFailure(`/repos/${owner}/${repo}/pulls/comments/${comment.id}`, {
          method: "DELETE",
        });
      }

      const reviews = await this.requestJson<GitHubReview[]>(
        `/repos/${owner}/${repo}/pulls/${pullNumber}/reviews?per_page=100`,
      );
      for (const review of reviews) {
        if (!isGandalfComment(review.body ?? "")) {
          continue;
        }
        if (review.state === "CHANGES_REQUESTED" || review.state === "APPROVED") {
          await this.requestIgnoreFailure(
            `/repos/${owner}/${repo}/pulls/${pullNumber}/reviews/${review.id}/dismissals`,
            {
              method: "PUT",
              body: JSON.stringify({
                message: "Superseded by a newer Gandalf review.",
                event: "DISMISS",
              }),
            },
          );
        }
      }
    } catch {
      // Re-runs should still post a fresh review if cleanup is not permitted.
    }
  }

  private async neutralizeLegacyIssueComment(
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<void> {
    try {
      const comments = await this.requestJson<GitHubComment[]>(
        `/repos/${owner}/${repo}/issues/${pullNumber}/comments?per_page=100`,
      );
      const existing = comments.find((comment) => isGandalfComment(comment.body ?? ""));
      if (!existing) {
        return;
      }

      await this.requestJson<GitHubComment>(`/repos/${owner}/${repo}/issues/comments/${existing.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          body: [
            COMMENT_MARKER,
            "Gandalf now posts pull request reviews with inline comments.",
            "See the latest Gandalf review on this pull request for the current verdict and findings.",
          ].join("\n"),
        }),
      });
    } catch {
      // A leftover issue comment is less important than posting the new review.
    }
  }

  private async requestJson<T>(pathname: string, init: RequestInit = {}): Promise<T> {
    const response = await this.request(pathname, {
      ...init,
      headers: {
        Accept: "application/vnd.github+json",
        ...(init.headers ?? {}),
      },
    });
    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  private async requestText(pathname: string, headers: Record<string, string>): Promise<string> {
    const response = await this.request(pathname, { headers });
    return response.text();
  }

  private async requestIgnoreFailure(pathname: string, init: RequestInit): Promise<void> {
    try {
      await this.request(pathname, {
        ...init,
        headers: {
          Accept: "application/vnd.github+json",
          ...(init.headers ?? {}),
        },
      });
    } catch {
      // Best-effort cleanup.
    }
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
      throw new GitHubApiError(
        response.status,
        detail,
        `GitHub API ${init.method ?? "GET"} ${pathname} failed (${response.status}): ${detail.slice(0, 400)}`,
      );
    }

    return response;
  }
}

export function isRetryableReviewError(error: unknown): boolean {
  if (!(error instanceof GitHubApiError) || error.status !== 422) {
    return false;
  }

  const detail = error.detail.toLowerCase();
  return (
    detail.includes("request changes") ||
    detail.includes("can not approve") ||
    detail.includes("cannot approve") ||
    detail.includes("own pull request") ||
    detail.includes("review cannot be requested") ||
    detail.includes("line") ||
    detail.includes("diff") ||
    detail.includes("position") ||
    detail.includes("pull_request_review_thread") ||
    detail.includes("comment")
  );
}

function withDowngradeNote(body: string): string {
  if (body.includes("GitHub required this review to be posted as a comment")) {
    return body;
  }
  return `${body.trim()}\n\n_GitHub required this review to be posted as a comment. The Gandalf verdict above is unchanged._\n`;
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
