import { TimeoutError } from "../errors.js";

export interface TimeoutHandle {
  signal: AbortSignal;
  cancel: () => void;
}

export function createTimeout(timeoutSeconds: number): TimeoutHandle {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutSeconds * 1000);

  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timer);
    },
  };
}

export function throwIfAborted(signal: AbortSignal, timeoutSeconds: number): void {
  if (signal.aborted) {
    throw new TimeoutError(`Review exceeded hard timeout of ${timeoutSeconds}s.`);
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === "AbortError") ||
    (typeof error === "object" &&
      error !== null &&
      "name" in error &&
      (error as { name: string }).name === "AbortError")
  );
}
