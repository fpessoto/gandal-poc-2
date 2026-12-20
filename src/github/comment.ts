import type { Finding, ReviewOutput, Severity } from "../llm/schema.js";

export const COMMENT_MARKER = "<!-- gandalf-review:v1 -->";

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
}

const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];

export function renderReviewComment(context: CommentContext): string {
  const grouped = groupBySeverity(context.review.findings);
  const verdictLabel = verdictLabelPt(context.review.verdict);
  const guardrailBadge =
    context.redactionCount > 0
      ? `🛡️ Guardrails: ${context.redactionCount} redação(ões) DLP aplicadas antes do modelo`
      : "🛡️ Guardrails: DLP ativo, nenhum segredo detectado";

  const lines: string[] = [
    COMMENT_MARKER,
    "## Gandalf 2.0 — Code Review",
    "",
    `**Veredito:** ${verdictLabel}`,
    "",
    context.review.summary,
    "",
    `${guardrailBadge}${context.truncated ? " · diff truncado pelo budget" : ""}`,
    "",
    `| Campo | Valor |`,
    `| --- | --- |`,
    `| Modelo | \`${context.model}\` |`,
    `| Provider | \`${context.provider}\` |`,
    `| Session | \`${context.sessionId}\` |`,
    `| config_hash | \`${shortHash(context.configHash)}\` |`,
    `| skill_version | \`${shortHash(context.skillVersion)}\` |`,
    `| Findings | ${context.review.findings.length} |`,
    "",
  ];

  if (context.review.findings.length === 0) {
    lines.push("Nenhum finding reportado.");
  } else {
    for (const severity of SEVERITY_ORDER) {
      const items = grouped[severity];
      if (!items || items.length === 0) {
        continue;
      }
      lines.push(`### ${severity.toUpperCase()} (${items.length})`);
      lines.push("");
      for (const finding of items) {
        lines.push(renderFinding(finding));
        lines.push("");
      }
    }
  }

  lines.push("---");
  lines.push(
    context.dryRun
      ? "_Dry-run local: nenhum comentário foi publicado e nenhuma chamada de rede foi feita._"
      : "_Review gerado pelo Gandalf 2.0. Use o `session_id` acima para auditoria no Langfuse._",
  );

  return lines.join("\n").trim() + "\n";
}

function renderFinding(finding: Finding): string {
  return [
    `**${finding.title}** · \`${finding.file}:${finding.line}\` · ${finding.category}`,
    "",
    finding.explanation,
    "",
    `**Sugestão:** ${finding.suggestion}`,
  ].join("\n");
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

function verdictLabelPt(verdict: ReviewOutput["verdict"]): string {
  switch (verdict) {
    case "approve":
      return "Approve";
    case "comment":
      return "Comment";
    case "request_changes":
      return "Request changes";
  }
}

function shortHash(value: string): string {
  return value.slice(0, 12);
}

export function isGandalfComment(body: string): boolean {
  return body.includes(COMMENT_MARKER);
}
