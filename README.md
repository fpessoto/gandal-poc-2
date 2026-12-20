# Gandalf 2.0 — PoC (Phase 1 + Phase 2)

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
4. The workflow uses `GITHUB_TOKEN` with least privilege: `contents: read`, `pull-requests: write`.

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
- `.agents/skills/*.md` — per-stage skills: security, correctness, maintainability

The core validates the YAML with Zod and computes:

- `config_hash` — SHA-256 of the manifest + skills
- `skill_version` — SHA-256 of the skills

Guardrails applied **outside the prompt**:

- DLP/redaction of secrets and PII **before** any model call
- diff ceiling (`maxDiffChars`, `maxFiles`)
- hard timeout (`AbortController`)
- MCP/tool allowlist against the internal registry

Each review creates **1 session = 1 trace** in Langfuse, tagged with `session_id`, `model`, `provider`, `config_hash`, `skill_version`, `repo`, and `pr_number`. The pull request comment links to the Langfuse session, the root trace, and the GitHub Actions run when those URLs can be resolved.

## Cloud Agent observability

Cursor Cloud Agents can send one Langfuse trace per agent turn: prompts, model generations, token and context usage, tool calls, skills, and subagents. Follow the [Langfuse Cursor integration guide](https://langfuse.com/integrations/developer-tools/cursor).

Hosted Cloud Agents do not read `~/.cursor`, so this repository versions the plugin hooks in [`.cursor/hooks.json`](.cursor/hooks.json). `@langfuse/cursor-observability-plugin` is currently unpublished on the public npm registry, so the official bundled `0.1.0` runtime from [langfuse/cursor-observability-plugin](https://github.com/langfuse/cursor-observability-plugin) is vendored at `vendor/cursor-observability-plugin` and installed as a `file:` devDependency. Each hook runs `node ./vendor/cursor-observability-plugin/dist/index.mjs` from the project root, which works in Cloud Agents without a global install. The plugin needs Node.js 22 or newer.

Cloud Agent capture notes:

- Project hooks start only after the agent has a writable workspace. Early read-only turns are not traced.
- `sessionStart`, `sessionEnd`, `beforeMCPExecution`, and `afterMCPExecution` do not fire in hosted Cloud Agents. They stay registered so the same file also works in the Cursor IDE, CLI, and self-hosted workers.
- The remaining lifecycle hooks still capture models, token and context usage (`stop` / `preCompact`), skills (`beforeReadFile` and related tool calls), tool calls, and subagents.

Enable tracing with Cloud Agent secrets. Never commit keys or `.cursor/langfuse.json`.

1. Create a Langfuse Cloud project in the EU region and copy the API keys.
2. In the Cursor Cloud Agents dashboard, add these secrets:
   - `LANGFUSE_PUBLIC_KEY`
   - `LANGFUSE_SECRET_KEY`
   - `LANGFUSE_BASE_URL=https://cloud.langfuse.com` (EU region)
3. Start a new Cloud Agent on this repository. Tracing stays off until all three values are present.
4. In Langfuse, search for traces named `Cursor Turn`.

Local IDE or CLI tracing can use the same environment variables, or `~/.cursor/langfuse.json`. Do not commit that file.

## Test with a synthetic PR

The `examples/synthetic-app/` directory is fully synthetic.

1. Merge this PoC into `main`
2. Open a PR that changes `examples/synthetic-app/src/inventory.ts` (for example an inverted condition or a fake secret)
3. The `pr-review.yml` workflow calls `gandalf-reusable.yml`
4. The bot publishes (or updates) an idempotent comment on the PR
5. Open the Langfuse session or trace link in the comment, or search for `session_id` (`pr-<n>-run-<runId>`)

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

## Scripts

- `npm run typecheck` — TypeScript strict
- `npm test` — Vitest
- `npm run build` — compile `dist/`
- `npm run gandalf -- --dry-run --diff <file>` — local review
