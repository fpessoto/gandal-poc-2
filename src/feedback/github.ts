import { GitHubApiError } from "../errors.js";
import { isGandalfComment } from "../github/comment.js";
import { isGandalfFindingComment } from "../github/inline-comment.js";
import { extractGandalfTraceContext } from "../github/meta.js";
import type { CollectedComment, CollectedReaction } from "./collect.js";

interface GitHubUser {
  login?: string;
}

interface GitHubReview {
  id: number;
  body?: string | null;
  html_url?: string;
  user?: GitHubUser;
}

interface GitHubReviewComment {
  id: number;
  body?: string | null;
  html_url?: string;
  pull_request_review_id?: number | null;
  user?: GitHubUser;
}

interface GitHubIssueComment {
  id: number;
  body?: string | null;
  html_url?: string;
  user?: GitHubUser;
}

interface GitHubReaction {
  id: number;
  content?: string;
  user?: GitHubUser;
}

interface GitHubPull {
  number: number;
}

export class FeedbackGitHubClient {
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly apiBase: string;

  constructor(token: string, fetchImpl: typeof fetch = fetch, apiBase = "https://api.github.com") {
    if (!token) {
      throw new Error("GITHUB_TOKEN is required to collect live pull request feedback.");
    }
    this.token = token;
    this.fetchImpl = fetchImpl;
    this.apiBase = apiBase.replace(/\/+$/, "");
  }

  async listRecentPullNumbers(owner: string, repo: string, limit = 20): Promise<number[]> {
    const pulls = await this.paginate<GitHubPull>(
      `/repos/${owner}/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=50`,
      limit,
    );
    return pulls.map((pull) => pull.number);
  }

  async collectPullRequestComments(
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<{ comments: CollectedComment[]; reactions: CollectedReaction[] }> {
    const repoLabel = `${owner}/${repo}`;
    const reviews = await this.paginate<GitHubReview>(
      `/repos/${owner}/${repo}/pulls/${prNumber}/reviews?per_page=100`,
    );
    const reviewComments = await this.paginate<GitHubReviewComment>(
      `/repos/${owner}/${repo}/pulls/${prNumber}/comments?per_page=100`,
    );
    const issueComments = await this.paginate<GitHubIssueComment>(
      `/repos/${owner}/${repo}/issues/${prNumber}/comments?per_page=100`,
    );

    const reviewTraceById = new Map<number, string>();
    const comments: CollectedComment[] = [];

    for (const review of reviews) {
      const body = review.body ?? "";
      if (!isGandalfComment(body)) {
        continue;
      }
      const traceId = extractGandalfTraceContext(body).traceId;
      if (traceId) {
        reviewTraceById.set(review.id, traceId);
      }
      comments.push({
        id: `review-${review.id}`,
        kind: "review",
        body,
        url: review.html_url ?? `https://github.com/${repoLabel}/pull/${prNumber}#pullrequestreview-${review.id}`,
        repo: repoLabel,
        prNumber,
      });
    }

    for (const comment of reviewComments) {
      const body = comment.body ?? "";
      if (!isGandalfFindingComment(body) && !isGandalfComment(body)) {
        continue;
      }
      comments.push({
        id: String(comment.id),
        kind: "review-comment",
        body,
        url:
          comment.html_url ??
          `https://github.com/${repoLabel}/pull/${prNumber}#discussion_r${comment.id}`,
        repo: repoLabel,
        prNumber,
        parentTraceId: comment.pull_request_review_id
          ? reviewTraceById.get(comment.pull_request_review_id)
          : firstTrace(reviewTraceById),
      });
    }

    for (const comment of issueComments) {
      const body = comment.body ?? "";
      if (!isGandalfComment(body)) {
        continue;
      }
      comments.push({
        id: `issue-${comment.id}`,
        kind: "issue-comment",
        body,
        url: comment.html_url ?? `https://github.com/${repoLabel}/pull/${prNumber}#issuecomment-${comment.id}`,
        repo: repoLabel,
        prNumber,
      });
    }

    const reactions: CollectedReaction[] = [];
    for (const comment of comments) {
      const listed = await this.listReactions(owner, repo, prNumber, comment);
      reactions.push(...listed);
    }

    return { comments, reactions };
  }

  private async listReactions(
    owner: string,
    repo: string,
    prNumber: number,
    comment: CollectedComment,
  ): Promise<CollectedReaction[]> {
    const pathname = reactionPath(owner, repo, prNumber, comment);
    const items = await this.paginate<GitHubReaction>(`${pathname}?per_page=100`);
    return items.map((reaction) => ({
      id: String(reaction.id),
      commentId: comment.id,
      content: reaction.content ?? "",
      userLogin: reaction.user?.login ?? "unknown",
    }));
  }

  private async paginate<T>(pathname: string, limit = Number.POSITIVE_INFINITY): Promise<T[]> {
    const items: T[] = [];
    let next: string | undefined = pathname.startsWith("http") ? pathname : `${this.apiBase}${pathname}`;

    while (next && items.length < limit) {
      const response = await this.fetchImpl(next, {
        method: "GET",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "gandalf-poc-2",
        },
      });
      if (!response.ok) {
        const detail = await response.text();
        throw new GitHubApiError(
          response.status,
          detail,
          `GitHub API GET ${pathname} failed (${response.status}): ${detail.slice(0, 400)}`,
        );
      }
      const page = (await response.json()) as T[];
      items.push(...page);
      next = parseNextLink(response.headers.get("Link"));
    }

    return items.slice(0, limit);
  }
}

function reactionPath(
  owner: string,
  repo: string,
  prNumber: number,
  comment: CollectedComment,
): string {
  if (comment.kind === "review") {
    const reviewId = comment.id.replace(/^review-/, "");
    return `/repos/${owner}/${repo}/pulls/${prNumber}/reviews/${reviewId}/reactions`;
  }
  if (comment.kind === "issue-comment") {
    const commentId = comment.id.replace(/^issue-/, "");
    return `/repos/${owner}/${repo}/issues/comments/${commentId}/reactions`;
  }
  return `/repos/${owner}/${repo}/pulls/comments/${comment.id}/reactions`;
}

function parseNextLink(linkHeader: string | null): string | undefined {
  if (!linkHeader) {
    return undefined;
  }
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match?.[1]) {
      return match[1];
    }
  }
  return undefined;
}

function firstTrace(reviewTraceById: Map<number, string>): string | undefined {
  return reviewTraceById.values().next().value;
}
