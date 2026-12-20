import { isAbortError } from "../guardrails/timeout.js";

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export async function fetchWithRetry(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  attempts = 6,
): Promise<Response> {
  let lastResponse: Response | undefined;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, init);
      if (response.ok || !RETRYABLE_STATUS.has(response.status) || attempt === attempts) {
        return response;
      }
      lastResponse = response;
      await sleep(await retryDelayMs(response, attempt), init.signal);
      continue;
    } catch (error) {
      if (isAbortError(error) || attempt === attempts) {
        throw error;
      }
    }

    await sleep(500 * 2 ** (attempt - 1), init.signal);
  }

  if (lastResponse) {
    return lastResponse;
  }
  throw new Error("LLM request failed after retries.");
}

export async function retryDelayMs(response: Response, attempt: number): Promise<number> {
  const headerDelay = parseRetryAfterHeader(response.headers.get("retry-after"));
  if (headerDelay !== undefined) {
    return headerDelay;
  }

  if (response.status === 429) {
    try {
      const bodyDelay = parseRetryDelayFromBody(await response.clone().text());
      if (bodyDelay !== undefined) {
        return bodyDelay;
      }
    } catch {
      // Fall through to exponential backoff when the error body cannot be read.
    }
    return Math.min(60_000, 5_000 * attempt);
  }

  return 500 * 2 ** (attempt - 1);
}

export function parseRetryAfterHeader(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const dateMs = Date.parse(value);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

export function parseRetryDelayFromBody(body: string): number | undefined {
  const match = body.match(/retry in ([0-9]+(?:\.[0-9]+)?)\s*s/i);
  if (!match?.[1]) {
    return undefined;
  }
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return undefined;
  }
  return Math.ceil(seconds * 1000) + 250;
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    };

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
