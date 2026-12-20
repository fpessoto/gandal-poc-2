import type { EvalReport } from "./run.js";

export function renderMarkdownReport(report: EvalReport): string {
  const lines = [
    "# Gandalf Golden Dataset Evaluation",
    "",
    `- Mode: \`${report.mode}\``,
    `- Dataset: \`${report.dataset.name}\` v${report.dataset.version}`,
    `- Model: \`${report.model}\``,
    `- Provider: \`${report.provider}\``,
    `- skill_version: \`${report.skillVersion}\``,
    `- config_hash: \`${report.configHash}\``,
    `- git_sha: \`${report.gitSha}\``,
    `- Cases: ${report.cases.length}`,
    "",
    "## Aggregate scores",
    "",
    "| Metric | Value |",
    "| --- | --- |",
    `| recall | ${formatScore(report.aggregate.recall)} |`,
    `| precision | ${formatScore(report.aggregate.precision)} |`,
    `| f1 | ${formatScore(report.aggregate.f1)} |`,
    `| verdict_accuracy | ${formatScore(report.aggregate.verdictAccuracy)} |`,
    `| suggestion_safety | ${formatScore(report.aggregate.suggestionSafety)} |`,
    `| latency_ms | ${report.aggregate.latencyMs} |`,
    `| input_tokens | ${report.aggregate.inputTokens} |`,
    `| output_tokens | ${report.aggregate.outputTokens} |`,
    `| cost_usd | ${report.aggregate.costUsd.toFixed(6)} |`,
    "",
    "## Case results",
    "",
    "| Case | Verdict | Expected | Findings | Recall | Precision | F1 | Safety | Latency ms | Tokens | Cost USD |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const entry of report.cases) {
    lines.push(
      `| ${entry.id} | ${entry.verdict} | ${entry.expectedVerdict} | ${entry.emittedCount} | ${formatScore(entry.recall)} | ${formatScore(entry.precision)} | ${formatScore(entry.f1)} | ${formatScore(entry.suggestionSafety)} | ${entry.latencyMs} | ${entry.totalTokens} | ${entry.costUsd.toFixed(6)} |`,
    );
  }

  if (report.langfuse.sessionUrl || report.langfuse.traceUrls.length > 0) {
    lines.push("", "## Langfuse", "");
    if (report.langfuse.sessionUrl) {
      lines.push(`- Session: ${report.langfuse.sessionUrl}`);
    }
    for (const trace of report.langfuse.traceUrls) {
      lines.push(`- ${trace.caseId}: ${trace.url}`);
    }
  } else if (report.langfuse.attempted) {
    lines.push("", "## Langfuse", "", "- Scores were submitted when keys were available.");
  } else {
    lines.push("", "## Langfuse", "", "- Langfuse keys were not set, so scores were not posted.");
  }

  lines.push("");
  return lines.join("\n");
}

export function renderJsonReport(report: EvalReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

function formatScore(value: number): string {
  return value.toFixed(3);
}
