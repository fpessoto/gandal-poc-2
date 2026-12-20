export const DEFAULT_LANGFUSE_BASE_URL = "https://cloud.langfuse.com";
const PROJECT_LOOKUP_TIMEOUT_MS = 5_000;

export interface ReviewLinks {
  langfuseBaseUrl?: string;
  langfuseProjectId?: string;
  sessionUrl?: string;
  traceUrl?: string;
  actionsRunUrl?: string;
  actionsRunId?: string;
}

export function langfuseBaseUrl(env: NodeJS.ProcessEnv): string {
  return (env.LANGFUSE_BASE_URL?.trim() || DEFAULT_LANGFUSE_BASE_URL).replace(/\/+$/, "");
}

export function langfuseSessionUrl(baseUrl: string, projectId: string, sessionId: string): string {
  return `${trimTrailingSlash(baseUrl)}/project/${projectId}/sessions/${encodeURIComponent(sessionId)}`;
}

export function langfuseTraceUrl(baseUrl: string, projectId: string, traceId: string): string {
  return `${trimTrailingSlash(baseUrl)}/project/${projectId}/traces/${encodeURIComponent(traceId)}`;
}

export function githubActionsRunUrl(env: NodeJS.ProcessEnv): string | undefined {
  const serverUrl = env.GITHUB_SERVER_URL?.trim().replace(/\/+$/, "");
  const repository = env.GITHUB_REPOSITORY?.trim();
  const runId = env.GITHUB_RUN_ID?.trim();
  if (!serverUrl || !repository || !runId) {
    return undefined;
  }
  return `${serverUrl}/${repository}/actions/runs/${runId}`;
}

export async function resolveLangfuseProjectId(options: {
  env: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  allowNetwork?: boolean;
}): Promise<string | undefined> {
  const explicit = options.env.LANGFUSE_PROJECT_ID?.trim();
  if (explicit) {
    return explicit;
  }

  if (options.allowNetwork === false) {
    return undefined;
  }

  const publicKey = options.env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = options.env.LANGFUSE_SECRET_KEY?.trim();
  if (!publicKey || !secretKey) {
    return undefined;
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? PROJECT_LOOKUP_TIMEOUT_MS;
  const endpoint = `${langfuseBaseUrl(options.env)}/api/public/projects`;
  const auth = Buffer.from(`${publicKey}:${secretKey}`, "utf8").toString("base64");

  try {
    const response = await fetchImpl(endpoint, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${auth}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      return undefined;
    }

    const payload = (await response.json()) as { data?: Array<{ id?: unknown }> };
    const id = payload.data?.[0]?.id;
    return typeof id === "string" && id.trim().length > 0 ? id.trim() : undefined;
  } catch {
    return undefined;
  }
}

export async function resolveReviewLinks(options: {
  env: NodeJS.ProcessEnv;
  sessionId: string;
  traceId?: string;
  fetchImpl?: typeof fetch;
  allowNetwork?: boolean;
}): Promise<ReviewLinks> {
  const baseUrl = langfuseBaseUrl(options.env);
  const projectId = await resolveLangfuseProjectId({
    env: options.env,
    fetchImpl: options.fetchImpl,
    allowNetwork: options.allowNetwork,
  });
  const actionsRunUrl = githubActionsRunUrl(options.env);
  const actionsRunId = options.env.GITHUB_RUN_ID?.trim() || undefined;

  const links: ReviewLinks = {};
  if (projectId) {
    links.langfuseBaseUrl = baseUrl;
    links.langfuseProjectId = projectId;
    links.sessionUrl = langfuseSessionUrl(baseUrl, projectId, options.sessionId);
    if (options.traceId) {
      links.traceUrl = langfuseTraceUrl(baseUrl, projectId, options.traceId);
    }
  }
  if (actionsRunUrl && actionsRunId) {
    links.actionsRunUrl = actionsRunUrl;
    links.actionsRunId = actionsRunId;
  }
  return links;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}
