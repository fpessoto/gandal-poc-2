import { describe, expect, it, vi } from "vitest";
import { GitHubClient } from "../src/github/client.js";
import { COMMENT_MARKER } from "../src/github/comment.js";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("GitHub Reviews API client", () => {
  it("posts a pull request review with inline comments", async () => {
    const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const pathname = String(url);
      if (pathname.includes("/pulls/7/comments") && (!init?.method || init.method === "GET")) {
        return jsonResponse(200, []);
      }
      if (pathname.includes("/pulls/7/reviews") && (!init?.method || init.method === "GET")) {
        return jsonResponse(200, []);
      }
      if (pathname.includes("/issues/7/comments") && (!init?.method || init.method === "GET")) {
        return jsonResponse(200, []);
      }
      if (pathname.endsWith("/pulls/7/reviews") && init?.method === "POST") {
        return jsonResponse(200, { id: 99, state: "CHANGES_REQUESTED" });
      }
      throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${pathname}`);
    });

    const client = new GitHubClient("token", fetchImpl as unknown as typeof fetch);
    const result = await client.submitPullRequestReview({
      owner: "fpessoto",
      repo: "gandal-poc-2",
      pullNumber: 7,
      commitId: "abc123",
      event: "REQUEST_CHANGES",
      body: `${COMMENT_MARKER}\n**Verdict:** Request changes\n`,
      comments: [
        {
          path: "src/inventory.ts",
          body: "Please fix this.",
          line: 12,
          side: "RIGHT",
        },
      ],
      fallbackBody: `${COMMENT_MARKER}\nfallback\n`,
    });

    expect(result).toEqual({
      id: 99,
      event: "REQUEST_CHANGES",
      commentsPosted: true,
      eventDowngraded: false,
    });

    const post = fetchImpl.mock.calls.find(
      (call) => String(call[0]).endsWith("/pulls/7/reviews") && call[1]?.method === "POST",
    );
    expect(post).toBeDefined();
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
      commit_id: "abc123",
      event: "REQUEST_CHANGES",
      comments: [{ path: "src/inventory.ts", line: 12, side: "RIGHT" }],
    });
  });

  it("falls back to COMMENT when GitHub Actions is not permitted to approve", async () => {
    const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const pathname = String(url);
      if ((!init?.method || init.method === "GET") && pathname.includes("/comments")) {
        return jsonResponse(200, []);
      }
      if ((!init?.method || init.method === "GET") && pathname.includes("/reviews")) {
        return jsonResponse(200, []);
      }
      if (pathname.endsWith("/pulls/7/reviews") && init?.method === "POST") {
        const payload = JSON.parse(String(init.body)) as { event: string };
        if (payload.event === "APPROVE") {
          return new Response(
            JSON.stringify({
              message: "Unprocessable Entity",
              errors: ["GitHub Actions is not permitted to approve pull requests."],
            }),
            { status: 422 },
          );
        }
        return jsonResponse(200, { id: 102, state: "COMMENTED" });
      }
      throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${pathname}`);
    });

    const client = new GitHubClient("token", fetchImpl as unknown as typeof fetch);
    const result = await client.submitPullRequestReview({
      owner: "fpessoto",
      repo: "gandal-poc-2",
      pullNumber: 7,
      commitId: "abc123",
      event: "APPROVE",
      body: `${COMMENT_MARKER}\n**Verdict:** Approve\n`,
      comments: [],
      fallbackBody: `${COMMENT_MARKER}\n**Verdict:** Approve\n`,
    });

    expect(result.event).toBe("COMMENT");
    expect(result.eventDowngraded).toBe(true);
    const posts = fetchImpl.mock.calls.filter(
      (call) => String(call[0]).endsWith("/pulls/7/reviews") && call[1]?.method === "POST",
    );
    expect(posts).toHaveLength(2);
    expect(JSON.parse(String(posts[1]?.[1]?.body)).event).toBe("COMMENT");
    expect(JSON.parse(String(posts[1]?.[1]?.body)).body).toContain("**Verdict:** Approve");
  });

  it("falls back to COMMENT when GitHub rejects REQUEST_CHANGES", async () => {
    const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const pathname = String(url);
      if ((!init?.method || init.method === "GET") && pathname.includes("/comments")) {
        return jsonResponse(200, []);
      }
      if ((!init?.method || init.method === "GET") && pathname.includes("/reviews")) {
        return jsonResponse(200, []);
      }
      if (pathname.endsWith("/pulls/7/reviews") && init?.method === "POST") {
        const payload = JSON.parse(String(init.body)) as { event: string };
        if (payload.event === "REQUEST_CHANGES") {
          return new Response(
            JSON.stringify({
              message: "Unprocessable Entity",
              errors: ["Review Can not request changes on your own pull request"],
            }),
            { status: 422 },
          );
        }
        return jsonResponse(200, { id: 100, state: "COMMENTED" });
      }
      throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${pathname}`);
    });

    const client = new GitHubClient("token", fetchImpl as unknown as typeof fetch);
    const result = await client.submitPullRequestReview({
      owner: "fpessoto",
      repo: "gandal-poc-2",
      pullNumber: 7,
      commitId: "abc123",
      event: "REQUEST_CHANGES",
      body: `${COMMENT_MARKER}\n**Verdict:** Request changes\n`,
      comments: [
        {
          path: "src/inventory.ts",
          body: "Please fix this.",
          line: 12,
          side: "RIGHT",
        },
      ],
      fallbackBody: `${COMMENT_MARKER}\nfallback\n`,
    });

    expect(result.event).toBe("COMMENT");
    expect(result.eventDowngraded).toBe(true);
    expect(result.commentsPosted).toBe(true);

    const posts = fetchImpl.mock.calls.filter(
      (call) => String(call[0]).endsWith("/pulls/7/reviews") && call[1]?.method === "POST",
    );
    expect(posts).toHaveLength(2);
    expect(JSON.parse(String(posts[1]?.[1]?.body)).event).toBe("COMMENT");
    expect(JSON.parse(String(posts[1]?.[1]?.body)).body).toContain("**Verdict:** Request changes");
    expect(JSON.parse(String(posts[1]?.[1]?.body)).body).toContain(
      "GitHub required this review to be posted as a comment",
    );
  });

  it("moves findings into the review body when GitHub rejects an inline position", async () => {
    const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const pathname = String(url);
      if ((!init?.method || init.method === "GET") && pathname.includes("/comments")) {
        return jsonResponse(200, []);
      }
      if ((!init?.method || init.method === "GET") && pathname.includes("/reviews")) {
        return jsonResponse(200, []);
      }
      if (pathname.endsWith("/pulls/7/reviews") && init?.method === "POST") {
        const payload = JSON.parse(String(init.body)) as { comments: unknown[]; event: string };
        if (payload.comments.length > 0) {
          return new Response(
            JSON.stringify({
              message: "Unprocessable Entity",
              errors: [
                {
                  resource: "PullRequestReviewComment",
                  field: "pull_request_review_thread.line",
                  code: "invalid",
                  message: "Line could not be processed",
                },
              ],
            }),
            { status: 422 },
          );
        }
        return jsonResponse(200, { id: 101, state: "COMMENTED" });
      }
      throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${pathname}`);
    });

    const client = new GitHubClient("token", fetchImpl as unknown as typeof fetch);
    const result = await client.submitPullRequestReview({
      owner: "fpessoto",
      repo: "gandal-poc-2",
      pullNumber: 7,
      commitId: "abc123",
      event: "COMMENT",
      body: `${COMMENT_MARKER}\ninline summary\n`,
      comments: [
        {
          path: "src/inventory.ts",
          body: "Please fix this.",
          line: 12,
          side: "RIGHT",
        },
      ],
      fallbackBody: `${COMMENT_MARKER}\n### Findings not posted inline\nPossible SQL injection\n`,
    });

    expect(result.commentsPosted).toBe(false);
    const posts = fetchImpl.mock.calls.filter(
      (call) => String(call[0]).endsWith("/pulls/7/reviews") && call[1]?.method === "POST",
    );
    const lastPayload = JSON.parse(String(posts.at(-1)?.[1]?.body)) as {
      comments: unknown[];
      body: string;
    };
    expect(lastPayload.comments).toEqual([]);
    expect(lastPayload.body).toContain("Possible SQL injection");
  });
});
