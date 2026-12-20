import { isAbortError } from "../guardrails/timeout.js";

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export async function fetchWithRetry(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  attempts = 4,
): Promise<Response> {
  let lastResponse: Response | undefined;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, init);
      if (response.ok || !RETRYABLE_STATUS.has(response.status) || attempt === attempts) {
        return response;
      }
      lastResponse = response;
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
