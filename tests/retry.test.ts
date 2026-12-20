import { describe, expect, it, vi } from "vitest";
import { fetchWithRetry } from "../src/llm/retry.js";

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
});
