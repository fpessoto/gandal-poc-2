import { describe, expect, it, vi } from "vitest";
import {
  LANGFUSE_OBSERVATIONS_READ_PATH,
  LANGFUSE_SCORES_READ_PATH,
  listLangfuseObservations,
  listLangfuseScores,
} from "../src/observability/langfuse-query.js";

const env = {
  LANGFUSE_PUBLIC_KEY: "pk-live",
  LANGFUSE_SECRET_KEY: "sk-live",
  LANGFUSE_BASE_URL: "https://langfuse.example",
};

describe("Langfuse Cloud v3/v2 query client", () => {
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
    });

    expect(observations).toEqual([
      expect.objectContaining({
        id: "obs-1",
        traceId: "trace-1",
        name: "stage:security-and-secrets",
      }),
    ]);
  });
});
