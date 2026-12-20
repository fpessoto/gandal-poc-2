# Gandalf 2.0 — PoC (Fase 1 + Fase 2)

Plataforma central de **PR Code Review** com **1 core** + config declarativa **`.agents/`** por repositório.

Arquitetura: **Opção A — Híbrido Agnóstico**.  
Custo do PoC pessoal: **~US$ 0** (GitHub Actions Free Tier + Google AI Studio Gemini Free Tier + Langfuse Cloud).

## Setup

1. Node.js 20+
2. `npm install`
3. Secrets no GitHub (Settings → Secrets):
   - `GEMINI_API_KEY`
   - `LANGFUSE_PUBLIC_KEY`
   - `LANGFUSE_SECRET_KEY`
   - `LANGFUSE_BASE_URL` = `https://cloud.langfuse.com`
4. O workflow usa `GITHUB_TOKEN` com privilégio mínimo: `contents: read`, `pull-requests: write`.

Local, sem rede:

```bash
npm install
npm test
npm run gandalf -- --dry-run --diff examples/synthetic-app/diffs/security.diff
```

Troca de modelo só por config/env:

```bash
GANDALF_MODEL=gemini-helium npm run gandalf -- --dry-run --diff examples/synthetic-app/diffs/logic.diff
```

Provider enterprise (LiteLLM Proxy + AWS Bedrock Converse API), sem mudar código:

```bash
GANDALF_PROVIDER=openai-compatible
LLM_BASE_URL=https://litellm.internal
LLM_API_KEY=...
LLM_MODEL=bedrock-converse-model
```

## Configuração `.agents/`

- `.agents/gandalf.yaml` — manifesto (`version`, `agent`, `provider`, `model`, `limits`, `guardrails`, `stages`)
- `.agents/skills/*.md` — skills por etapa: segurança, correção, manutenibilidade

O core valida o YAML com Zod e calcula:

- `config_hash` — SHA-256 do manifesto + skills
- `skill_version` — SHA-256 das skills

Guardrails aplicados **fora do prompt**:

- DLP/redação de segredos e PII **antes** de qualquer chamada ao modelo
- teto de diff (`maxDiffChars`, `maxFiles`)
- timeout rígido (`AbortController`)
- allowlist de MCP/tools contra o registry interno

Cada review gera **1 sessão = 1 trace** no Langfuse, com `session_id`, `model`, `provider`, `config_hash`, `skill_version`, `repo` e `pr_number`.

## Testar com PR sintético

O diretório `examples/synthetic-app/` é 100% sintético.

1. Faça merge deste PoC na `main`
2. Abra um PR alterando `examples/synthetic-app/src/inventory.ts` (ex.: condição invertida ou segredo fake)
3. O workflow `pr-review.yml` chama `gandalf-reusable.yml`
4. O bot publica (ou atualiza) um comentário idempotente no PR
5. No Langfuse, busque o `session_id` do comentário (`pr-<n>-run-<runId>`)

Dry-run local dos 3 diffs:

```bash
npm run gandalf -- --dry-run --diff examples/synthetic-app/diffs/security.diff
npm run gandalf -- --dry-run --diff examples/synthetic-app/diffs/logic.diff
npm run gandalf -- --dry-run --diff examples/synthetic-app/diffs/style.diff
```

## PoC pessoal (~US$ 0) vs. Equivalente Enterprise

| Camada | PoC pessoal (~US$ 0) | Equivalente Enterprise |
| --- | --- | --- |
| Execução | GitHub Actions Free Tier, 1 runner efêmero por PR | AWS Strands / ECS Fargate em VPC privada |
| Gateway | Gemini direto (Free Tier) ou endpoint OpenAI-compatible | LiteLLM Proxy + AWS Bedrock Converse API |
| Modelo | `gemini-3.5-flash-lite` (override `GANDALF_MODEL`) | Modelo aprovado no gateway corporativo |
| Observabilidade | Langfuse Cloud (`https://cloud.langfuse.com`) | Langfuse self-hosted na AWS |
| Guardrails | DLP, budget, timeout, MCP allowlist no core | Mesmo core + IAM, egress e MCP Registry internos |
| Config do time | `.agents/gandalf.yaml` + skills | O mesmo contrato `.agents/` |

O GitHub Actions é só o adaptador de gatilho/sandbox. O contrato `.agents/` permanece igual na empresa.

## Scripts

- `npm run typecheck` — TypeScript strict
- `npm test` — Vitest
- `npm run build` — compila `dist/`
- `npm run gandalf -- --dry-run --diff <arquivo>` — review local
