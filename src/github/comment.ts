import type { Finding, ReviewOutput, Severity, Verdict } from "../llm/schema.js";
import { countBySeverity } from "../review/consolidate.js";
import { renderInlineComment } from "./inline-comment.js";
import { extractTraceId, renderGandalfMeta } from "./meta.js";

export const COMMENT_MARKER = "<!-- gandalf-review:v1 -->";

export interface StageStatus {
  id: string;
  verdict: Verdict;
  findingsCount: number;
}

export interface CommentContext {
  review: ReviewOutput;
  model: string;
  provider: string;
  sessionId: string;
  configHash: string;
  skillVersion: string;
  redactionCount: number;
  truncated: boolean;
  dryRun: boolean;
  sessionUrl?: string;
  traceUrl?: string;
  traceId?: string;
  actionsRunUrl?: string;
  actionsRunId?: string;
  stages?: StageStatus[];
  inlineCount?: number;
  fallbackFindings?: Finding[];
  includeFindingsInBody?: boolean;
  eventDowngraded?: boolean;
  criticSummary?: string;
}

const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];

export function renderReviewComment(context: CommentContext): string {
  const counts = countBySeverity(context.review.findings);
  const fallbackFindings = context.fallbackFindings ?? [];
  const includeFindingsInBody = context.includeFindingsInBody ?? context.dryRun;
  const bodyFindings = includeFindingsInBody ? context.review.findings : fallbackFindings;
  const inlineCount = context.inlineCount ?? 0;
  const sessionCell = context.sessionUrl
    ? `[${context.sessionId}](${context.sessionUrl})`
    : `\`${context.sessionId}\``;
  const traceId = context.traceId?.trim() || (context.traceUrl ? extractTraceId(context.traceUrl) : undefined);
  const metaMarker = renderGandalfMeta({
    traceId,
    stage: "review",
  });

  const lines: string[] = [
    COMMENT_MARKER,
    ...(metaMarker ? [metaMarker] : []),
    "## Gandalf 2.0 — Code Review",
    "",
    `**Verdict:** ${verdictLabel(context.review.verdict)}`,
    "",
    verdictDescription(context.review.verdict),
    "",
    context.review.summary,
    "",
    "### Findings overview",
    "",
    `- Critical: ${counts.critical}`,
    `- High: ${counts.high}`,
    `- Medium: ${counts.medium}`,
    `- Low: ${counts.low}`,
  ];

  if (counts.info > 0) {
    lines.push(`- Info: ${counts.info}`);
  }

  lines.push(
    `- Posted inline: ${inlineCount}`,
    `- Included in this summary: ${includeFindingsInBody ? context.review.findings.length : fallbackFindings.length}`,
    "",
  );

  if (context.criticSummary) {
    lines.push(context.criticSummary, "");
  }

  if (context.stages && context.stages.length > 0) {
    lines.push("### Stages", "");
    for (const stage of context.stages) {
      const noun = stage.findingsCount === 1 ? "finding" : "findings";
      lines.push(`- ${stage.id}: ${stage.findingsCount} ${noun}`);
    }
    lines.push("");
  }

  lines.push("### Guardrails", "", renderGuardrailSummary(context), "", `| Field | Value |`, `| --- | --- |`);
  lines.push(
    `| Model | \`${context.model}\` |`,
    `| Provider | \`${context.provider}\` |`,
    `| Session | ${sessionCell} |`,
  );

  if (context.traceUrl) {
    lines.push(`| Trace | [View trace in Langfuse](${context.traceUrl}) |`);
  }
  if (context.actionsRunUrl && context.actionsRunId) {
    lines.push(
      `| Workflow run | [Actions run #${context.actionsRunId}](${context.actionsRunUrl}) |`,
    );
  }

  lines.push(
    `| config_hash | \`${shortHash(context.configHash)}\` |`,
    `| skill_version | \`${shortHash(context.skillVersion)}\` |`,
    `| Findings | ${context.review.findings.length} |`,
    "",
  );

  if (context.review.findings.length === 0) {
    lines.push("No findings reported. Gandalf did not flag issues in the reviewed diff.");
    lines.push("");
  } else if (bodyFindings.length === 0) {
    lines.push(
      "Each finding is posted as an inline comment on the Files changed tab so it can be inspected and resolved individually.",
    );
    lines.push("");
  } else {
    lines.push(includeFindingsInBody ? "### Findings" : "### Findings not posted inline", "");
    const grouped = groupBySeverity(bodyFindings);
    for (const severity of SEVERITY_ORDER) {
      const items = grouped[severity];
      if (!items || items.length === 0) {
        continue;
      }
      lines.push(`#### ${severityLabel(severity)} (${items.length})`);
      lines.push("");
      for (const finding of items) {
        lines.push(
          renderInlineComment(finding, undefined, {
            meta: {
              traceId,
              stage: finding.category,
              category: finding.category,
            },
          }).trim(),
        );
        lines.push("");
      }
    }
  }

  if (context.eventDowngraded) {
    lines.push(
      "_GitHub required this review to be posted as a comment. The Gandalf verdict above is unchanged._",
    );
    lines.push("");
  }

  lines.push("---");
  lines.push(renderFooter(context));

  return lines.join("\n").trim() + "\n";
}

function renderGuardrailSummary(context: CommentContext): string {
  const parts: string[] = [];

  if (context.redactionCount > 0) {
    const noun = context.redactionCount === 1 ? "value" : "values";
    parts.push(
      `Gandalf redacted ${context.redactionCount} secret or personal-data ${noun} in the diff before sending it to the model.`,
    );
  } else {
    parts.push("DLP was enabled, and no secrets or personal data were detected in the reviewed diff.");
  }

  if (context.truncated) {
    parts.push(
      "The diff was truncated because it exceeded the review budget, so some files or lines were not inspected.",
    );
  }

  return parts.join(" ");
}

function renderFooter(context: CommentContext): string {
  if (context.dryRun) {
    return "_Local dry-run: no pull request review was published._";
  }

  const auditBits: string[] = [];
  if (context.sessionUrl) {
    auditBits.push(`[session](${context.sessionUrl})`);
  }
  if (context.traceUrl) {
    auditBits.push(`[trace](${context.traceUrl})`);
  }
  if (context.actionsRunUrl && context.actionsRunId) {
    auditBits.push(`[Actions run #${context.actionsRunId}](${context.actionsRunUrl})`);
  }

  if (auditBits.length === 0) {
    return "_Review generated by Gandalf 2.0. Use the session id above to audit this run in Langfuse._";
  }

  return `_Review generated by Gandalf 2.0. Audit this run via ${auditBits.join(" · ")}._`;
}

function groupBySeverity(findings: Finding[]): Partial<Record<Severity, Finding[]>> {
  const grouped: Partial<Record<Severity, Finding[]>> = {};
  for (const finding of findings) {
    const bucket = grouped[finding.severity] ?? [];
    bucket.push(finding);
    grouped[finding.severity] = bucket;
  }
  return grouped;
}

export function verdictLabel(verdict: ReviewOutput["verdict"]): string {
  switch (verdict) {
    case "approve":
      return "Approve";
    case "comment":
      return "Comment";
    case "request_changes":
      return "Request changes";
  }
}

function verdictDescription(verdict: ReviewOutput["verdict"]): string {
  switch (verdict) {
    case "approve":
      return "No blocking issues were found. This change looks ready to merge from Gandalf's review.";
    case "comment":
      return "Gandalf found notes worth reading, but nothing that should block the merge on its own.";
    case "request_changes":
      return "Please address the findings before merging. Each note explains the risk and a practical fix.";
  }
}

function severityLabel(severity: Severity): string {
  switch (severity) {
    case "critical":
      return "Critical";
    case "high":
      return "High";
    case "medium":
      return "Medium";
    case "low":
      return "Low";
    case "info":
      return "Info";
  }
}

function shortHash(value: string): string {
  return value.slice(0, 12);
}

export function isGandalfComment(body: string): boolean {
  return body.includes(COMMENT_MARKER);
}

export function verdictToReviewEvent(
  verdict: Verdict,
): "APPROVE" | "COMMENT" | "REQUEST_CHANGES" {
  switch (verdict) {
    case "approve":
      return "APPROVE";
    case "comment":
      return "COMMENT";
    case "request_changes":
      return "REQUEST_CHANGES";
  }
}
