# Synthetic app

Código 100% sintético para o PoC do Gandalf 2.0.

- `src/inventory.ts` — módulo base limpo
- `diffs/security.diff` — segredo hardcoded + SQL concatenado
- `diffs/logic.diff` — condição de estoque invertida
- `diffs/style.diff` — nomes `tmp` / `data1`

Use com:

```bash
npm run gandalf -- --dry-run --diff examples/synthetic-app/diffs/security.diff
```
