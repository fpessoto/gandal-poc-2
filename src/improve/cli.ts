#!/usr/bin/env node
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_AUTO_IMPROVE_MAX_TRACES, fetchLowScoringSignals } from "./fetch.js";
import { openAutoImproveDraftPr } from "./github-pr.js";
import {
  proposeSkillImprovements,
  renderProposalReport,
  validateProposalAgainstGoldenDataset,
} from "./propose.js";

export interface AutoImproveCliArgs {
  dryRun: boolean;
  openPr: boolean;
  runLiveEval: boolean;
  minFeedbackCount: number;
  maxTraces: number;
  repoRoot?: string;
  help: boolean;
}

export function parseAutoImproveCliArgs(argv: string[]): AutoImproveCliArgs {
  const args: AutoImproveCliArgs = {
    dryRun: true,
    openPr: false,
    runLiveEval: false,
    minFeedbackCount: 1,
    maxTraces: DEFAULT_AUTO_IMPROVE_MAX_TRACES,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--dry-run" || token === "--mock") {
      args.dryRun = true;
      args.openPr = false;
      continue;
    }
    if (token === "--open-pr") {
      args.openPr = true;
      args.dryRun = false;
      continue;
    }
    if (token === "--run-live-eval") {
      args.runLiveEval = true;
      continue;
    }
    if (token === "--min-feedback-count") {
      const parsed = Number(argv[i + 1]);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error("--min-feedback-count must be a non-negative integer.");
      }
      args.minFeedbackCount = parsed;
      i += 1;
      continue;
    }
    if (token === "--max-traces") {
      const parsed = Number(argv[i + 1]);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error("--max-traces must be a positive integer.");
      }
      args.maxTraces = parsed;
      i += 1;
      continue;
    }
    if (token === "--repo-root") {
      args.repoRoot = argv[i + 1];
      i += 1;
      continue;
    }
    if (token === "--help" || token === "-h") {
      args.help = true;
    }
  }

  if (argv.includes("--dry-run") || argv.includes("--mock")) {
    args.dryRun = true;
    args.openPr = false;
  } else if (args.openPr) {
    args.dryRun = false;
  }

  return args;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  let args: AutoImproveCliArgs;
  try {
    args = parseAutoImproveCliArgs(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  if (args.help) {
    printHelp();
    return 0;
  }

  const repoRoot = path.resolve(args.repoRoot ?? process.cwd());

  try {
    const signals = await fetchLowScoringSignals({
      dryRun: args.dryRun,
      maxTraces: args.maxTraces,
    });
    if (signals.length < args.minFeedbackCount) {
      process.stdout.write(
        renderProposalReport({
          mode: args.dryRun ? "dry-run" : "live",
          proposal: {
            groups: [],
            updates: [],
            evidenceMarkdown: `Only ${signals.length} low-scoring signal(s) were found; min_feedback_count is ${args.minFeedbackCount}.`,
          },
          skippedReason: "Not enough low-scoring feedback to propose a skill change.",
        }),
      );
      return 0;
    }

    const proposal = await proposeSkillImprovements({
      signals,
      repoRoot,
      dryRun: args.dryRun,
    });

    const liveEval = Boolean(args.runLiveEval && process.env.GEMINI_API_KEY?.trim());
    const evalReport =
      proposal.updates.length > 0
        ? await validateProposalAgainstGoldenDataset({
            repoRoot,
            updates: proposal.updates,
            live: liveEval,
          })
        : undefined;

    let openedPrUrl: string | undefined;
    if (args.openPr) {
      if (proposal.updates.length === 0) {
        throw new Error("No skill updates were proposed, so no pull request was opened.");
      }
      const reportMarkdown = renderProposalReport({
        mode: "live",
        proposal,
        evalReport,
      });
      const opened = await openAutoImproveDraftPr({
        repoRoot,
        updates: proposal.updates,
        reportMarkdown,
      });
      openedPrUrl = opened.url;
    }

    process.stdout.write(
      renderProposalReport({
        mode: args.dryRun ? "dry-run" : "live",
        proposal,
        evalReport,
        openedPrUrl,
      }),
    );
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Gandalf auto-improve failed: ${message}\n`);
    return 1;
  }
}

function printHelp(): void {
  process.stdout.write(`Gandalf 2.0 human-in-the-loop auto-improve

Usage:
  npm run auto-improve -- [--dry-run] [--open-pr] [--run-live-eval] [--min-feedback-count <n>] [--max-traces <n>]

Default mode is --dry-run: read fixture or Langfuse signals, print a proposal, write nothing, and open no pull request.
--open-pr creates branch gandalf/auto-improve-<timestamp>, commits only .agents/skills/*.md, and opens a draft pull request.
--max-traces caps unique Langfuse observation lookups per run (default 10), preferring recent pr_comment_feedback.
This command never pushes to main and never merges.
Scores are read with GET /api/public/v3/scores. Trace observations are read with GET /api/public/v2/observations.
`);
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (import.meta.url === entry) {
  const code = await main();
  process.exit(code);
}
