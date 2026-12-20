import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LANGFUSE_OBSERVATIONS_READ_PATH,
  LANGFUSE_QUERY_MAX_RETRIES,
  LANGFUSE_QUERY_MAX_RETRY_DELAY_MS,
  LANGFUSE_SCORES_READ_PATH,
  listLangfuseObservations,
  listLangfuseScores,
  resetLangfuseQueryPacingForTests,
} from "../src/observability/langfuse-query.js";

const env = {
  LANGFUSE_PUBLIC_KEY: "pk-live",
  LANGFUSE_SECRET_KEY: "sk-live",
  LANGFUSE_BASE_URL: "https://langfuse.example",
};

const rateLimitedBody = JSON.stringify({
  message: "Rate limit exceeded",
  code: "rate_limited",
  details: {
    retryAfterSeconds: 47,
    limit: 30,
    remaining: 0,
    resetAt: "2026-12-20T22:23:57.417Z",
  },
});

describe("Langfuse Cloud v3/v2 query client", () => {
  afterEach(() => {
    resetLangfuseQueryPacingForTests();
  });

  it("reads scores from GET /api/public/v3/scores and never from the deprecated scores path", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      expect(url.startsWith(`https://langfuse.example${LANGFUSE_SCORES_READ_PATH}`)).toBe(true);
      expect(url).not.toContain("/api/public/scores?");
      expect(url).toContain("name=pr_comment_feedback");
      expect(url).toContain("fields=details%2Csubject");
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "score-1",
              name: "pr_comment_feedback",
              value: 0,
              dataType: "NUMERIC",
              subject: { kind: "trace", id: "trace-1" },
              comment: "thumbs down",
              metadata: { category: "security" },
            },
          ],
          meta: {},
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const scores = await listLangfuseScores({
      name: "pr_comment_feedback",
      dataType: "NUMERIC",
      valueMax: 0,
      env,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      minRequestIntervalMs: 0,
    });

    expect(scores).toHaveLength(1);
    expect(scores[0]?.traceId).toBe("trace-1");
    expect(scores[0]?.value).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("reads observations from GET /api/public/v2/observations", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      expect(url.startsWith(`https://langfuse.example${LANGFUSE_OBSERVATIONS_READ_PATH}`)).toBe(true);
      expect(url).not.toContain("/api/public/traces");
      expect(url).not.toContain("/api/public/sessions");
      expect(url).toContain("traceId=trace-1");
      expect(url).toContain("fromStartTime=");
      expect(url).toContain("toStartTime=");
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "obs-1",
              traceId: "trace-1",
              name: "stage:security-and-secrets",
              type: "GENERATION",
              metadata: { stage: "security-and-secrets" },
            },
          ],
          meta: { cursor: null },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const observations = await listLangfuseObservations({
      traceId: "trace-1",
      env,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      minRequestIntervalMs: 0,
    });

    expect(observations).toEqual([
      expect.objectContaining({
        id: "obs-1",
        traceId: "trace-1",
        name: "stage:security-and-secrets",
      }),
    ]);
  });

  it("retries GET /api/public/v3/scores after HTTP 429 using details.retryAfterSeconds", async () => {
    const sleepImpl = vi.fn(async () => undefined);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response(rateLimitedBody, { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: "score-1", name: "pr_comment_feedback", value: 0, traceId: "trace-1" }],
            meta: {},
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const scores = await listLangfuseScores({
      name: "pr_comment_feedback",
      env,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleepImpl,
      minRequestIntervalMs: 0,
    });

    expect(scores).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleepImpl).toHaveBeenCalledWith(47_000);
  });

  it("retries GET /api/public/v2/observations after HTTP 429 using the Retry-After header", async () => {
    const sleepImpl = vi.fn(async () => undefined);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(rateLimitedBody, {
          status: 429,
          headers: { "Retry-After": "12" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: "obs-1", traceId: "trace-1", name: "stage:security-and-secrets" }],
            meta: { cursor: null },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const observations = await listLangfuseObservations({
      traceId: "trace-1",
      env,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleepImpl,
      minRequestIntervalMs: 0,
    });

    expect(observations).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleepImpl).toHaveBeenCalledWith(12_000);
  });

  it("bounds 429 retry delay and fails after the retry budget is exhausted", async () => {
    const sleepImpl = vi.fn(async () => undefined);
    const fetchImpl = vi.fn(async () => new Response(rateLimitedBody, { status: 429, headers: { "Retry-After": "90" } }));

    await expect(
      listLangfuseScores({
        name: "pr_comment_feedback",
        env,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleepImpl,
        minRequestIntervalMs: 0,
      }),
    ).rejects.toThrow(/failed \(429\)/);

    expect(fetchImpl).toHaveBeenCalledTimes(LANGFUSE_QUERY_MAX_RETRIES + 1);
    expect(sleepImpl).toHaveBeenCalledTimes(LANGFUSE_QUERY_MAX_RETRIES);
    expect(sleepImpl).toHaveBeenCalledWith(LANGFUSE_QUERY_MAX_RETRY_DELAY_MS);
  });
});
