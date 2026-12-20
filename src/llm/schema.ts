import { z } from "zod";

export const severitySchema = z.enum(["critical", "high", "medium", "low", "info"]);
export const verdictSchema = z.enum(["approve", "comment", "request_changes"]);

export const findingSchema = z.object({
  severity: severitySchema,
  category: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().nonnegative(),
  endLine: z.number().int().positive().optional(),
  title: z.string().min(1),
  explanation: z.string().min(1),
  impact: z.string().min(1),
  suggestion: z.string().min(1),
  replacement: z.string().min(1).optional(),
});

export const reviewOutputSchema = z.object({
  summary: z.string().min(1),
  verdict: verdictSchema,
  findings: z.array(findingSchema),
});

export type Severity = z.infer<typeof severitySchema>;
export type Verdict = z.infer<typeof verdictSchema>;
export type Finding = z.infer<typeof findingSchema>;
export type ReviewOutput = z.infer<typeof reviewOutputSchema>;

export const REVIEW_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "verdict", "findings"],
  properties: {
    summary: { type: "string" },
    verdict: { type: "string", enum: ["approve", "comment", "request_changes"] },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "severity",
          "category",
          "file",
          "line",
          "title",
          "explanation",
          "impact",
          "suggestion",
        ],
        properties: {
          severity: {
            type: "string",
            enum: ["critical", "high", "medium", "low", "info"],
          },
          category: { type: "string" },
          file: { type: "string" },
          line: {
            type: "integer",
            description:
              "First RIGHT-side line of the finding. The range line through endLine must cover only the targeted code.",
          },
          endLine: {
            type: "integer",
            description:
              "Last RIGHT-side line of a multi-line finding. Do not include a previous block's closing brace, a blank separator, or a neighboring declaration.",
          },
          title: { type: "string" },
          explanation: { type: "string" },
          impact: { type: "string" },
          suggestion: {
            type: "string",
            description:
              "Practical fix. Include an illustrative fenced snippet when a code change would help. This text is not applied as a GitHub suggestion.",
          },
          replacement: {
            type: "string",
            description:
              "Exact source that GitHub would apply as a clickable suggestion, replacing line through endLine verbatim. Emit only for a self-contained replacement; otherwise omit it.",
          },
        },
      },
    },
  },
} as const;

export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const direct = tryParseJsonObject(trimmed);
  if (direct !== undefined) {
    return direct;
  }

  const unfenced = unwrapOuterFence(trimmed);
  const parsed = tryParseJsonObject(unfenced);
  if (parsed !== undefined) {
    return parsed;
  }

  throw new Error("Model output did not contain a JSON object.");
}

function unwrapOuterFence(raw: string): string {
  if (!raw.startsWith("```")) {
    return raw;
  }
  const withoutOpen = raw.replace(/^```(?:json)?\s*/i, "");
  const closing = withoutOpen.lastIndexOf("```");
  return (closing >= 0 ? withoutOpen.slice(0, closing) : withoutOpen).trim();
}

function normalizeReviewOutput(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }

  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.findings)) {
    return value;
  }

  return {
    ...record,
    findings: record.findings.map((finding) => normalizeFinding(finding)),
  };
}

function normalizeFinding(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }

  const finding = { ...(value as Record<string, unknown>) };
  if (typeof finding.replacement === "string" && finding.replacement.trim().length === 0) {
    delete finding.replacement;
  }
  if (finding.replacement === null) {
    delete finding.replacement;
  }
  if (finding.endLine === null || finding.endLine === 0) {
    delete finding.endLine;
  }
  return finding;
}

function tryParseJsonObject(candidate: string): unknown | undefined {
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    return undefined;
  }

  try {
    return JSON.parse(candidate.slice(start, end + 1)) as unknown;
  } catch {
    return undefined;
  }
}

export function parseReviewOutput(raw: string): ReviewOutput {
  const parsed = normalizeReviewOutput(extractJsonObject(raw));
  const result = reviewOutputSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(
      `Structured review output failed validation: ${result.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  return result.data;
}
