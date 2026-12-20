# Gandalf 2.0 — PoC

Central **PR code review** platform with **one core** plus declarative **`.agents/`** config per repository.

Architecture: **Option A — Agnostic hybrid**.  
Personal PoC cost: **~$0** (GitHub Actions Free Tier + Google AI Studio Gemini Free Tier + Langfuse Cloud).

## Setup

1. Node.js 20+
2. `npm install`
3. GitHub secrets (Settings → Secrets):
   - `GEMINI_API_KEY`
   - `LANGFUSE_PUBLIC_KEY`
   - `LANGFUSE_SECRET_KEY`
   - `LANGFUSE_BASE_URL` = `https://cloud.langfuse.com`
   - Optional: `LANGFUSE_PROJECT_ID` (otherwise Gandalf looks it up at runtime)
4. The workflow uses `GITHUB_TOKEN` with least privilege: `contents: read`, `issues: read`, `pull-requests: write`.

Local, no network:

```bash
npm install
npm test
npm run gandalf -- --dry-run --diff examples/synthetic-app/diffs/security.diff
```

Switch models through config/env only:

```bash
GANDALF_MODEL=gemini-helium npm run gandalf -- --dry-run --diff examples/synthetic-app/diffs/logic.diff
```

Enterprise provider (LiteLLM Proxy + AWS Bedrock Converse API), without code changes:

```bash
GANDALF_PROVIDER=openai-compatible
LLM_BASE_URL=https://litellm.internal
LLM_API_KEY=...
LLM_MODEL=bedrock-converse-model
```

## `.agents/` configuration

- `.agents/gandalf.yaml` — manifest (`version`, `agent`, `provider`, `model`, `limits`, `guardrails`, `stages`)
- `.agents/skills/*.md` — per-stage skills for the 3-layer pipeline: `context`, `specialist`, and `critic`

Each stage declares a `role`:

1. **Layer 1 — `context`:** `context-and-intent` reads the pull request title, body, and any linked GitHub issue (`Fixes #123`, `Closes #123`, `#123`) and produces an intent brief.
2. **Layer 2 — `specialist`:** security, correctness, and maintainability stages review the redacted diff with that intent brief.
3. **Layer 3 — `critic`:** `critic-and-verifier` deduplicates overlapping findings, drops false positives, and validates severity, category, line anchors, and replacements.

Teams can enable, disable, or customize each stage in `.agents/gandalf.yaml` without changing platform code. If the critic stage fails, Gandalf falls back to deterministically deduplicated specialist findings.

The core validates the YAML with Zod and computes:

- `config_hash` — SHA-256 of the manifest + skills
- `skill_version` — SHA-256 of the skills

Guardrails applied **outside the prompt**:

- DLP/redaction of secrets and PII **before** any model call
- diff ceiling (`maxDiffChars`, `maxFiles`)
- hard timeout (`AbortController`)
- MCP/tool allowlist against the internal registry

Each review creates **1 session = 1 trace** in Langfuse, tagged with `session_id`, `model`, `provider`, `config_hash`, `skill_version`, `repo`, and `pr_number`. The pull request review links to the Langfuse session, the root trace, and the GitHub Actions run when those URLs can be resolved.

Gandalf posts a GitHub pull request review instead of a single issue comment. Findings that map to the PR diff are published as inline comments on the Files changed tab, with a clickable `suggestion` block only when the targeted line range is an exact, self-contained replacement. If the range includes unrelated adjacent lines, overlaps another inline comment, or otherwise cannot be applied verbatim, Gandalf degrades the suggestion to a normal fenced snippet. Findings that cannot be anchored stay in the top-level review body so nothing is dropped. The summary reports the overall verdict, severity counts, stage finding counts, the critic pass (`Specialist findings: N -> Verified final findings: M`), and guardrail results without concatenating contradictory stage prose.

## Observability

Gandalf itself is provider-agnostic: LLM adapters and Langfuse SDK/OTel tracing live in the review core. The same `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, and `LANGFUSE_BASE_URL` values, plus the Langfuse/OTLP backend, are shared across coding agents. Claude Code can export native OTLP; Cursor and Grok Build use the thin `.cursor/` adapters below.

Hosted Cloud Agents do not read `~/.cursor`, so this repository versions only [`.cursor/environment.json`](.cursor/environment.json) and [`.cursor/hooks.json`](.cursor/hooks.json). Environment setup downloads the official bundled [Langfuse Cursor plugin](https://github.com/langfuse/cursor-observability-plugin) outside the repo and checks its SHA-256 before extract, because `@langfuse/cursor-observability-plugin` is not on the public npm registry. Project `package.json` stays unchanged.

Cloud Agent notes:

- Hooks start only after the writable workspace is up.
- `sessionStart`, `sessionEnd`, and MCP hooks do not fire on hosted Cloud Agents. They stay registered for the IDE, CLI, and self-hosted workers.
- The other lifecycle hooks still capture models, token and context usage, skills, tool calls, and subagents.

Enable Cloud Agent tracing with dashboard secrets. Never commit keys or `.cursor/langfuse.json`.

- `LANGFUSE_PUBLIC_KEY`
- `LANGFUSE_SECRET_KEY`
- `LANGFUSE_BASE_URL=https://cloud.langfuse.com` (EU region)

Search Langfuse for traces named `Cursor Turn`. Follow the [Langfuse Cursor integration guide](https://langfuse.com/integrations/developer-tools/cursor).

## Test with a synthetic PR

The `examples/synthetic-app/` directory is fully synthetic.

1. Merge this PoC into `main`
2. Open a PR that changes `examples/synthetic-app/src/inventory.ts` (for example an inverted condition or a fake secret)
3. The `pr-review.yml` workflow calls `gandalf-reusable.yml`
4. The bot publishes a pull request review with inline comments, and supersedes earlier Gandalf reviews on re-run
5. Open the Langfuse session or trace link in the review, or search for `session_id` (`pr-<n>-run-<runId>`)

Local dry-run of the 3 diffs:

```bash
npm run gandalf -- --dry-run --diff examples/synthetic-app/diffs/security.diff
npm run gandalf -- --dry-run --diff examples/synthetic-app/diffs/logic.diff
npm run gandalf -- --dry-run --diff examples/synthetic-app/diffs/style.diff
```

## Personal PoC (~$0) vs. enterprise equivalent

| Layer | Personal PoC (~$0) | Enterprise equivalent |
| --- | --- | --- |
| Execution | GitHub Actions Free Tier, 1 ephemeral runner per PR | AWS Strands / ECS Fargate in a private VPC |
| Gateway | Direct Gemini (Free Tier) or an OpenAI-compatible endpoint | LiteLLM Proxy + AWS Bedrock Converse API |
| Model | `gemini-3.5-flash-lite` (override with `GANDALF_MODEL`) | Model approved on the corporate gateway |
| Observability | Langfuse Cloud (`https://cloud.langfuse.com`) | Self-hosted Langfuse on AWS |
| Guardrails | DLP, budget, timeout, MCP allowlist in the core | Same core + IAM, egress, and internal MCP Registry |
| Team config | `.agents/gandalf.yaml` + skills | The same `.agents/` contract |

GitHub Actions is only the trigger/sandbox adapter. The `.agents/` contract stays the same in the enterprise setup.

## Golden Dataset evaluation

Gandalf ships a versioned offline Golden Dataset in [`evals/golden-dataset/`](evals/golden-dataset/). Each case is a compact synthetic unified diff plus YAML ground truth: expected finding matchers (category, severity, line range, keywords), expected verdict, and whether the change should produce zero findings.

The harness runs Gandalf's real review pipeline against those diffs and reports:

- `recall`, `precision`, and `f1` from finding matches
- `verdict_accuracy` for exact verdict agreement
- `suggestion_safety` from the diff-aware suggestion validator
- `latency_ms` plus token and cost totals
- run tags: `config_hash`, `skill_version`, `model`, and `git_sha`

Clean cases measure false positives: emitting no findings scores precision `1.0`, and bogus findings on a clean diff lower precision.

### Local runs

Fast deterministic mode, no external LLM calls:

```bash
npm run eval -- --dry-run
npm run eval -- --dry-run --json
```

`--mock` is an alias for `--dry-run`.

Live mode calls the configured adapter (Gemini `gemini-3.5-flash-lite` by default). When `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are set, Gandalf posts traces and numeric Scores through `POST /api/public/scores`, honoring `LANGFUSE_BASE_URL` (default `https://cloud.langfuse.com`). Missing Langfuse keys never crash the run.

```bash
export GEMINI_API_KEY=...
export LANGFUSE_PUBLIC_KEY=...
export LANGFUSE_SECRET_KEY=...
export LANGFUSE_BASE_URL=https://cloud.langfuse.com
npm run eval
```

### CI

`.github/workflows/gandalf-eval.yml` runs on `workflow_dispatch` and on pull requests that change `.agents/**` or `evals/**`. The job writes the Markdown score table to `$GITHUB_STEP_SUMMARY`. If `GEMINI_API_KEY` is missing, including on fork pull requests, the workflow falls back to `--dry-run`.

## Online PR feedback

Reviewers can react with 👍 (`+1`) or 👎 (`-1`) on Gandalf inline review comments and pull request conversation comments. `npm run feedback` maps those reactions to Langfuse numeric scores named `pr_comment_feedback` (`+1` → `1`, `-1` → `0`). Pull request review summaries are still read so inline comments can inherit the parent review trace.

New Gandalf comments include a parseable marker:

```html
<!-- gandalf-meta: traceId=... stage=... category=... -->
```

Already-posted reviews still work because the collector also parses Langfuse `.../traces/<traceId>` links. Inline comments without their own trace reference inherit the parent review trace.

Each score uses a deterministic id (`sha256("pr_comment_feedback:" + commentId + ":" + reactionId)`) so repeated runs stay idempotent.

Langfuse Cloud API notes:

- Write scores with `POST /api/public/scores`
- Read scores with `GET /api/public/v3/scores` (`GET /api/public/scores` returns `410 Gone` on Langfuse Cloud)
- Read traces/observations with `GET /api/public/v2/observations` (`GET /api/public/traces` and `GET /api/public/sessions` return `410 Gone` on Langfuse Cloud)

```bash
npm run feedback -- --dry-run
npm run feedback -- --repo fpessoto/gandal-poc-2 --pr 3
```

`--dry-run` uses deterministic local fixture reactions and needs no network or API keys. Live mode needs `GITHUB_TOKEN` plus the Langfuse keys. `.github/workflows/gandalf-feedback.yml` runs on `workflow_dispatch` (optional `pr_number`) and daily at 03:00 UTC. If Langfuse secrets are absent, the workflow skips collection and exits successfully.

## Human-in-the-loop auto-improve

`npm run auto-improve` reads low-scoring Langfuse signals (`pr_comment_feedback <= 0`, or eval `recall < 1` / `precision < 1`), inspects the related observations, and proposes a small generic update to `.agents/skills/*.md`. The proposal is validated against the Golden Dataset. Observation lookups are capped at 10 unique traces per run (`--max-traces`), preferring the most recent `pr_comment_feedback` signals. Langfuse `429` responses are retried with `Retry-After` / `details.retryAfterSeconds` backoff, and public API reads are paced under the 30 requests/minute limit.

Safety guarantee: auto-improve never merges a pull request and never pushes to `main`. The default mode is dry-run. `--open-pr` creates branch `gandalf/auto-improve-<timestamp>`, commits only skill files, and opens a **draft** pull request for human approval.

```bash
npm run auto-improve -- --dry-run
npm run auto-improve -- --open-pr
npm run auto-improve -- --open-pr --run-live-eval
npm run auto-improve -- --open-pr --max-traces 10
```

`.github/workflows/gandalf-auto-improve.yml` is `workflow_dispatch` only. `dry_run` defaults to `true`. A human must trigger the workflow and later review any draft pull request.

## Scripts

- `npm run typecheck` — TypeScript strict
- `npm test` — Vitest
- `npm run build` — compile `dist/`
- `npm run gandalf -- --dry-run --diff <file>` — local review
- `npm run eval -- --dry-run` — Golden Dataset evaluation
- `npm run feedback -- --dry-run` — collect 👍/👎 PR reactions into Langfuse scores
- `npm run auto-improve -- --dry-run` — propose a human-reviewed skill improvement
