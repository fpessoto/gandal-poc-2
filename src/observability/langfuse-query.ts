import { langfuseBaseUrl } from "./links.js";

export const LANGFUSE_SCORES_WRITE_PATH = "/api/public/scores";
export const LANGFUSE_SCORES_READ_PATH = "/api/public/v3/scores";
export const LANGFUSE_OBSERVATIONS_READ_PATH = "/api/public/v2/observations";

export interface LangfuseQueryAuth {
  publicKey: string;
  secretKey: string;
  baseUrl: string;
}

export interface LangfuseScoreRecord {
  id: string;
  name: string;
  value: number | string | boolean;
  dataType?: string;
  source?: string;
  timestamp?: string;
  comment?: string;
  metadata?: Record<string, unknown>;
  traceId?: string;
  sessionId?: string;
  observationId?: string;
  subject?: {
    kind?: string;
    id?: string;
    traceId?: string;
  };
}

export interface LangfuseObservationRecord {
  id: string;
  traceId: string;
  name?: string;
  type?: string;
  startTime?: string;
  sessionId?: string;
  metadata?: Record<string, unknown>;
  input?: string;
  output?: string;
}

export interface LangfuseQueryOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

export class LangfuseQueryError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "LangfuseQueryError";
    this.status = status;
  }
}

export function resolveLangfuseQueryAuth(env: NodeJS.ProcessEnv = process.env): LangfuseQueryAuth | undefined {
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  if (!publicKey || !secretKey) {
    return undefined;
  }
  return {
    publicKey,
    secretKey,
    baseUrl: langfuseBaseUrl(env),
  };
}

export async function listLangfuseScores(options: {
  name?: string | string[];
  dataType?: string;
  valueMax?: number;
  valueMin?: number;
  traceId?: string | string[];
  fromTimestamp?: string;
  toTimestamp?: string;
  fields?: string;
  limit?: number;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<LangfuseScoreRecord[]> {
  const auth = resolveLangfuseQueryAuth(options.env ?? process.env);
  if (!auth) {
    throw new LangfuseQueryError("LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are required to read scores.");
  }

  const records: LangfuseScoreRecord[] = [];
  let cursor: string | undefined;

  do {
    const params = new URLSearchParams();
    params.set("fields", options.fields ?? "details,subject");
    params.set("limit", String(Math.min(options.limit ?? 100, 100)));
    if (options.name) {
      params.set("name", Array.isArray(options.name) ? options.name.join(",") : options.name);
    }
    if (options.dataType) {
      params.set("dataType", options.dataType);
    }
    if (options.valueMax !== undefined) {
      params.set("valueMax", String(options.valueMax));
    }
    if (options.valueMin !== undefined) {
      params.set("valueMin", String(options.valueMin));
    }
    if (options.traceId) {
      params.set("traceId", Array.isArray(options.traceId) ? options.traceId.join(",") : options.traceId);
    }
    if (options.fromTimestamp) {
      params.set("fromTimestamp", options.fromTimestamp);
    }
    if (options.toTimestamp) {
      params.set("toTimestamp", options.toTimestamp);
    }
    if (cursor) {
      params.set("cursor", cursor);
    }

    const payload = await langfuseGet<{
      data?: unknown[];
      meta?: { cursor?: string | null };
    }>(auth, `${LANGFUSE_SCORES_READ_PATH}?${params.toString()}`, options.fetchImpl);

    for (const item of payload.data ?? []) {
      const parsed = parseScoreRecord(item);
      if (parsed) {
        records.push(parsed);
      }
    }
    cursor = payload.meta?.cursor?.trim() || undefined;
  } while (cursor);

  return records;
}

export async function listLangfuseObservations(options: {
  traceId: string;
  fromStartTime?: string;
  toStartTime?: string;
  fields?: string;
  limit?: number;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<LangfuseObservationRecord[]> {
  const auth = resolveLangfuseQueryAuth(options.env ?? process.env);
  if (!auth) {
    throw new LangfuseQueryError(
      "LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are required to read observations.",
    );
  }

  const records: LangfuseObservationRecord[] = [];
  let cursor: string | undefined;
  const fromStartTime = options.fromStartTime ?? daysAgoIso(30);
  const toStartTime = options.toStartTime ?? new Date(Date.now() + 60_000).toISOString();

  do {
    const params = new URLSearchParams();
    params.set("traceId", options.traceId);
    params.set("fields", options.fields ?? "core,basic,metadata,io,trace_context");
    params.set("limit", String(Math.min(options.limit ?? 100, 1000)));
    params.set("fromStartTime", fromStartTime);
    params.set("toStartTime", toStartTime);
    params.set("expandMetadata", "stage,role,category");
    if (cursor) {
      params.set("cursor", cursor);
    }

    const payload = await langfuseGet<{
      data?: unknown[];
      meta?: { cursor?: string | null };
    }>(auth, `${LANGFUSE_OBSERVATIONS_READ_PATH}?${params.toString()}`, options.fetchImpl);

    for (const item of payload.data ?? []) {
      const parsed = parseObservationRecord(item);
      if (parsed) {
        records.push(parsed);
      }
    }
    cursor = payload.meta?.cursor?.trim() || undefined;
  } while (cursor);

  return records;
}

async function langfuseGet<T>(
  auth: LangfuseQueryAuth,
  pathname: string,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const authHeader = Buffer.from(`${auth.publicKey}:${auth.secretKey}`, "utf8").toString("base64");
  const response = await fetchImpl(`${auth.baseUrl}${pathname}`, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: `Basic ${authHeader}`,
    },
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new LangfuseQueryError(
      `Langfuse GET ${pathname.split("?")[0]} failed (${response.status}): ${detail.slice(0, 400)}`,
      response.status,
    );
  }

  return (await response.json()) as T;
}

function parseScoreRecord(value: unknown): LangfuseScoreRecord | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || typeof record.name !== "string") {
    return undefined;
  }

  const subject =
    record.subject && typeof record.subject === "object"
      ? (record.subject as LangfuseScoreRecord["subject"])
      : undefined;
  const metadata =
    record.metadata && typeof record.metadata === "object" && !Array.isArray(record.metadata)
      ? (record.metadata as Record<string, unknown>)
      : undefined;

  const traceId =
    stringField(record.traceId) ??
    stringField(subject?.traceId) ??
    (subject?.kind === "trace" ? stringField(subject.id) : undefined);

  return {
    id: record.id,
    name: record.name,
    value: (record.value as number | string | boolean) ?? 0,
    dataType: stringField(record.dataType),
    source: stringField(record.source),
    timestamp: stringField(record.timestamp),
    comment: stringField(record.comment),
    metadata,
    traceId,
    sessionId: stringField(record.sessionId) ?? (subject?.kind === "session" ? stringField(subject.id) : undefined),
    observationId:
      stringField(record.observationId) ??
      (subject?.kind === "observation" ? stringField(subject.id) : undefined),
    subject,
  };
}

function parseObservationRecord(value: unknown): LangfuseObservationRecord | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || typeof record.traceId !== "string") {
    return undefined;
  }
  const metadata =
    record.metadata && typeof record.metadata === "object" && !Array.isArray(record.metadata)
      ? (record.metadata as Record<string, unknown>)
      : undefined;

  return {
    id: record.id,
    traceId: record.traceId,
    name: stringField(record.name),
    type: stringField(record.type),
    startTime: stringField(record.startTime),
    sessionId: stringField(record.sessionId),
    metadata,
    input: stringField(record.input),
    output: stringField(record.output),
  };
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

export function numericScoreValue(value: number | string | boolean): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}
