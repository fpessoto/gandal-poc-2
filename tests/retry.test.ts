import { describe, expect, it, vi } from "vitest";
import {
  fetchWithRetry,
  parseRetryDelayFromBody,
  retryDelayMs,
} from "../src/llm/retry.js";

describe("LLM retry helper", () => {
  it("retries transient 503 responses and then succeeds", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const response = await fetchWithRetry(fetchImpl, "https://example.test", {
      method: "POST",
    });

    expect(response.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("honors Gemini retry-after guidance on 429 responses", async () => {
    expect(parseRetryDelayFromBody("Please retry in 28.333012153s.")).toBe(28584);

    const delayed = await retryDelayMs(
      new Response("Please retry in 1.2s.", {
        status: 429,
        headers: { "Retry-After": "0" },
      }),
      1,
    );
    expect(delayed).toBe(0);

    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("Please retry in 0.01s.", {
          status: 429,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const response = await fetchWithRetry(fetchImpl, "https://example.test", {
      method: "POST",
    });

    expect(response.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
