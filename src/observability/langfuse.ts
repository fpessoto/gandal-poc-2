import { randomBytes } from "node:crypto";

export interface TraceTags {
  session_id: string;
  model: string;
  provider: string;
  config_hash: string;
  skill_version: string;
  repo: string;
  pr_number: string;
}

export interface GenerationSpanInput {
  name: string;
  model: string;
  input: string;
  output: string;
  startTimeMs: number;
  endTimeMs: number;
  inputTokens: number;
  outputTokens: number;
  metadata?: Record<string, string | number | boolean>;
}

export interface SessionTracer {
  readonly enabled: boolean;
  readonly sessionId: string;
  readonly traceId?: string;
  recordGeneration(span: GenerationSpanInput): void;
  recordEvent(name: string, metadata?: Record<string, string | number | boolean>): void;
  setOutput(output: string): void;
  flush(): Promise<void>;
}

interface PendingSpan {
  name: string;
  kind: "span" | "generation" | "event";
  startTimeMs: number;
  endTimeMs: number;
  attributes: Record<string, string | number | boolean>;
}

const DEFAULT_BASE_URL = "https://cloud.langfuse.com";

export function createSessionTracer(options: {
  sessionId: string;
  tags: TraceTags;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): SessionTracer {
  const env = options.env ?? process.env;
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  const baseUrl = (env.LANGFUSE_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");

  if (!publicKey || !secretKey) {
    return new NoopTracer(options.sessionId);
  }

  return new LangfuseOtlpTracer({
    sessionId: options.sessionId,
    tags: options.tags,
    publicKey,
    secretKey,
    baseUrl,
    fetchImpl: options.fetchImpl ?? fetch,
  });
}

class NoopTracer implements SessionTracer {
  readonly enabled = false;
  readonly sessionId: string;
  readonly traceId = undefined;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }

  recordGeneration(): void {}
  recordEvent(): void {}
  setOutput(): void {}
  async flush(): Promise<void> {}
}

class LangfuseOtlpTracer implements SessionTracer {
  readonly enabled = true;
  readonly sessionId: string;
  readonly traceId: string;
  private readonly tags: TraceTags;
  private readonly publicKey: string;
  private readonly secretKey: string;
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly rootSpanId: string;
  private readonly startedAt: number;
  private readonly spans: PendingSpan[] = [];
  private output = "";

  constructor(options: {
    sessionId: string;
    tags: TraceTags;
    publicKey: string;
    secretKey: string;
    baseUrl: string;
    fetchImpl: typeof fetch;
  }) {
    this.sessionId = options.sessionId;
    this.tags = options.tags;
    this.publicKey = options.publicKey;
    this.secretKey = options.secretKey;
    this.endpoint = `${options.baseUrl}/api/public/otel/v1/traces`;
    this.fetchImpl = options.fetchImpl;
    this.traceId = randomBytes(16).toString("hex");
    this.rootSpanId = randomBytes(8).toString("hex");
    this.startedAt = Date.now();
  }

  recordGeneration(span: GenerationSpanInput): void {
    this.spans.push({
      name: span.name,
      kind: "generation",
      startTimeMs: span.startTimeMs,
      endTimeMs: span.endTimeMs,
      attributes: {
        "langfuse.observation.type": "generation",
        "langfuse.observation.model.name": span.model,
        "gen_ai.request.model": span.model,
        "langfuse.observation.input": span.input,
        "langfuse.observation.output": span.output,
        "langfuse.observation.usage_details": JSON.stringify({
          input: span.inputTokens,
          output: span.outputTokens,
          total: span.inputTokens + span.outputTokens,
        }),
        "gen_ai.usage.input_tokens": span.inputTokens,
        "gen_ai.usage.output_tokens": span.outputTokens,
        ...(span.metadata ?? {}),
      },
    });
  }

  recordEvent(name: string, metadata: Record<string, string | number | boolean> = {}): void {
    const now = Date.now();
    this.spans.push({
      name,
      kind: "event",
      startTimeMs: now,
      endTimeMs: now,
      attributes: {
        "langfuse.observation.type": "event",
        ...metadata,
      },
    });
  }

  setOutput(output: string): void {
    this.output = output;
  }

  async flush(): Promise<void> {
    const endedAt = Date.now();
    const tagList = [
      `session_id:${this.tags.session_id}`,
      `model:${this.tags.model}`,
      `provider:${this.tags.provider}`,
      `config_hash:${this.tags.config_hash}`,
      `skill_version:${this.tags.skill_version}`,
      `repo:${this.tags.repo}`,
      `pr_number:${this.tags.pr_number}`,
    ];

    const rootAttributes: Record<string, string | number | boolean> = {
      "langfuse.trace.name": "gandalf-pr-review",
      "langfuse.session.id": this.tags.session_id,
      "session.id": this.tags.session_id,
      "langfuse.trace.tags": JSON.stringify(tagList),
      "langfuse.observation.type": "span",
      "langfuse.observation.output": this.output,
      "langfuse.trace.metadata.session_id": this.tags.session_id,
      "langfuse.trace.metadata.model": this.tags.model,
      "langfuse.trace.metadata.provider": this.tags.provider,
      "langfuse.trace.metadata.config_hash": this.tags.config_hash,
      "langfuse.trace.metadata.skill_version": this.tags.skill_version,
      "langfuse.trace.metadata.repo": this.tags.repo,
      "langfuse.trace.metadata.pr_number": this.tags.pr_number,
    };

    const otlpSpans = [
      toOtlpSpan({
        traceId: this.traceId,
        spanId: this.rootSpanId,
        name: "gandalf-pr-review",
        startTimeMs: this.startedAt,
        endTimeMs: endedAt,
        attributes: rootAttributes,
      }),
      ...this.spans.map((span) =>
        toOtlpSpan({
          traceId: this.traceId,
          spanId: randomBytes(8).toString("hex"),
          parentSpanId: this.rootSpanId,
          name: span.name,
          startTimeMs: span.startTimeMs,
          endTimeMs: span.endTimeMs,
          attributes: {
            "langfuse.session.id": this.tags.session_id,
            ...span.attributes,
          },
        }),
      ),
    ];

    const body = {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "gandalf-poc-2" } },
            ],
          },
          scopeSpans: [
            {
              scope: { name: "gandalf" },
              spans: otlpSpans,
            },
          ],
        },
      ],
    };

    const auth = Buffer.from(`${this.publicKey}:${this.secretKey}`, "utf8").toString("base64");

    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Basic ${auth}`,
          "x-langfuse-ingestion-version": "4",
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const detail = await response.text();
        console.error(
          `Langfuse flush failed (${response.status}): ${detail.slice(0, 500)}`,
        );
      }
    } catch (error) {
      console.error(
        `Langfuse flush error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

function toOtlpSpan(input: {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTimeMs: number;
  endTimeMs: number;
  attributes: Record<string, string | number | boolean>;
}): Record<string, unknown> {
  const span: Record<string, unknown> = {
    traceId: input.traceId,
    spanId: input.spanId,
    name: input.name,
    kind: 1,
    startTimeUnixNano: msToNano(input.startTimeMs),
    endTimeUnixNano: msToNano(input.endTimeMs),
    attributes: Object.entries(input.attributes).map(([key, value]) => ({
      key,
      value: toOtlpValue(value),
    })),
  };
  if (input.parentSpanId) {
    span.parentSpanId = input.parentSpanId;
  }
  return span;
}

function toOtlpValue(value: string | number | boolean): Record<string, unknown> {
  if (typeof value === "boolean") {
    return { boolValue: value };
  }
  if (typeof value === "number") {
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  }
  return { stringValue: value };
}

function msToNano(ms: number): string {
  return `${BigInt(ms) * 1_000_000n}`;
}
