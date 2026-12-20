import { describe, expect, it, vi } from "vitest";
import {
  githubActionsRunUrl,
  langfuseSessionUrl,
  langfuseTraceUrl,
  resolveLangfuseProjectId,
  resolveReviewLinks,
} from "../src/observability/links.js";

describe("Langfuse and GitHub Actions deep links", () => {
  it("builds encoded Langfuse session and trace URLs", () => {
    expect(
      langfuseSessionUrl("https://cloud.langfuse.com/", "proj_123", "pr-12-run-99"),
    ).toBe("https://cloud.langfuse.com/project/proj_123/sessions/pr-12-run-99");
    expect(langfuseTraceUrl("https://cloud.langfuse.com", "proj_123", "trace/id")).toBe(
      "https://cloud.langfuse.com/project/proj_123/traces/trace%2Fid",
    );
  });

  it("uses LANGFUSE_PROJECT_ID without calling the projects API", async () => {
    const fetchImpl = vi.fn();
    const projectId = await resolveLangfuseProjectId({
      env: {
        LANGFUSE_PROJECT_ID: "proj_from_env",
        LANGFUSE_PUBLIC_KEY: "pk",
        LANGFUSE_SECRET_KEY: "sk",
        LANGFUSE_BASE_URL: "https://cloud.langfuse.com",
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(projectId).toBe("proj_from_env");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("resolves the project id from GET /api/public/projects", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://langfuse.example/api/public/projects");
      expect(init?.method).toBe("GET");
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe(
        `Basic ${Buffer.from("pk-live:sk-live", "utf8").toString("base64")}`,
      );
      return new Response(JSON.stringify({ data: [{ id: "proj_dynamic" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const projectId = await resolveLangfuseProjectId({
      env: {
        LANGFUSE_PUBLIC_KEY: "pk-live",
        LANGFUSE_SECRET_KEY: "sk-live",
        LANGFUSE_BASE_URL: "https://langfuse.example/",
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(projectId).toBe("proj_dynamic");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("falls back when the project lookup fails or times out", async () => {
    const failingFetch = vi.fn(async () => {
      throw new Error("network down");
    });
    await expect(
      resolveLangfuseProjectId({
        env: {
          LANGFUSE_PUBLIC_KEY: "pk",
          LANGFUSE_SECRET_KEY: "sk",
        },
        fetchImpl: failingFetch as unknown as typeof fetch,
      }),
    ).resolves.toBeUndefined();

    const timeoutFetch = vi.fn(async () => new Response("nope", { status: 503 }));
    await expect(
      resolveLangfuseProjectId({
        env: {
          LANGFUSE_PUBLIC_KEY: "pk",
          LANGFUSE_SECRET_KEY: "sk",
        },
        fetchImpl: timeoutFetch as unknown as typeof fetch,
      }),
    ).resolves.toBeUndefined();
  });

  it("builds a GitHub Actions run URL when the workflow env is present", () => {
    expect(
      githubActionsRunUrl({
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "fpessoto/gandal-poc-2",
        GITHUB_RUN_ID: "50645570226",
      }),
    ).toBe("https://github.com/fpessoto/gandal-poc-2/actions/runs/50645570226");

    expect(
      githubActionsRunUrl({
        GITHUB_REPOSITORY: "fpessoto/gandal-poc-2",
        GITHUB_RUN_ID: "50645570226",
      }),
    ).toBeUndefined();
  });

  it("returns session, trace, and Actions links together", async () => {
    const links = await resolveReviewLinks({
      env: {
        LANGFUSE_PROJECT_ID: "proj_123",
        LANGFUSE_BASE_URL: "https://cloud.langfuse.com",
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "fpessoto/gandal-poc-2",
        GITHUB_RUN_ID: "99",
      },
      sessionId: "pr-2-run-99",
      traceId: "abc123",
      allowNetwork: false,
    });

    expect(links.sessionUrl).toBe(
      "https://cloud.langfuse.com/project/proj_123/sessions/pr-2-run-99",
    );
    expect(links.traceUrl).toBe("https://cloud.langfuse.com/project/proj_123/traces/abc123");
    expect(links.actionsRunUrl).toBe("https://github.com/fpessoto/gandal-poc-2/actions/runs/99");
    expect(links.actionsRunId).toBe("99");
  });
});
