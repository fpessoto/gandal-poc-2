import { z } from "zod";
import { extractJsonObject } from "../llm/schema.js";

export const intentBriefSchema = z.object({
  summary: z.string().min(1),
  intent: z.string().min(1),
  acceptanceCriteria: z.array(z.string().min(1)).default([]),
  invariants: z.array(z.string().min(1)).default([]),
  diffMatchesIntent: z.boolean(),
  mismatchNotes: z.string().default(""),
});

export type IntentBrief = z.infer<typeof intentBriefSchema>;

export const INTENT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "summary",
    "intent",
    "acceptanceCriteria",
    "invariants",
    "diffMatchesIntent",
    "mismatchNotes",
  ],
  properties: {
    summary: { type: "string" },
    intent: { type: "string" },
    acceptanceCriteria: { type: "array", items: { type: "string" } },
    invariants: { type: "array", items: { type: "string" } },
    diffMatchesIntent: { type: "boolean" },
    mismatchNotes: { type: "string" },
  },
} as const;

export interface IntentSource {
  title: string;
  body?: string;
  ticketContext?: string;
  linkedIssues?: Array<{ number: number; title: string; body: string }>;
}

export function parseIntentBrief(raw: string): IntentBrief {
  const parsed = extractJsonObject(raw);
  const result = intentBriefSchema.safeParse(normalizeIntentBrief(parsed));
  if (!result.success) {
    throw new Error(
      `Structured intent output failed validation: ${result.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  return result.data;
}

export function fallbackIntentBrief(source: IntentSource): IntentBrief {
  const ticketBits = [
    source.ticketContext?.trim(),
    ...(source.linkedIssues ?? []).map(
      (issue) => `#${issue.number}: ${issue.title}${issue.body ? `\n${issue.body}` : ""}`,
    ),
  ].filter((value): value is string => Boolean(value && value.trim()));

  const hasTicket = ticketBits.length > 0;
  const body = source.body?.trim();
  const intent = [source.title.trim(), body, ...ticketBits].filter(Boolean).join("\n\n");

  return {
    summary: hasTicket
      ? "Intent was inferred from the pull request title, body, and linked ticket context because the context stage did not return a usable brief."
      : "No linked ticket was available. Intent was inferred from the pull request title, body, and diff.",
    intent: intent || source.title || "Review the supplied pull request diff.",
    acceptanceCriteria: hasTicket ? ticketBits : body ? [body] : [],
    invariants: [],
    diffMatchesIntent: true,
    mismatchNotes: hasTicket ? "" : "No linked GitHub issue or ticket was provided.",
  };
}

export function formatIntentBrief(brief: IntentBrief): string {
  return [
    "Intent brief:",
    `Summary: ${brief.summary}`,
    `Intent: ${brief.intent}`,
    `Diff matches intent: ${brief.diffMatchesIntent ? "yes" : "no"}`,
    brief.acceptanceCriteria.length > 0
      ? `Acceptance criteria:\n${brief.acceptanceCriteria.map((item) => `- ${item}`).join("\n")}`
      : "Acceptance criteria: none stated",
    brief.invariants.length > 0
      ? `Invariants:\n${brief.invariants.map((item) => `- ${item}`).join("\n")}`
      : "Invariants: none stated",
    brief.mismatchNotes.trim() ? `Mismatch notes: ${brief.mismatchNotes}` : "",
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}

function normalizeIntentBrief(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }

  const record = { ...(value as Record<string, unknown>) };
  if (typeof record.summary !== "string" && typeof record.intent === "string") {
    record.summary = record.intent;
  }
  if (typeof record.intent !== "string" && typeof record.summary === "string") {
    record.intent = record.summary;
  }
  if (!Array.isArray(record.acceptanceCriteria)) {
    record.acceptanceCriteria = [];
  }
  if (!Array.isArray(record.invariants)) {
    record.invariants = [];
  }
  if (typeof record.diffMatchesIntent !== "boolean") {
    record.diffMatchesIntent = true;
  }
  if (typeof record.mismatchNotes !== "string") {
    record.mismatchNotes = "";
  }
  return record;
}
