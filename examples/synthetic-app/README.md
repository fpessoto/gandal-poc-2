# Synthetic app

Fully synthetic code for the Gandalf 2.0 PoC.

- `src/inventory.ts` — clean base module
- `diffs/security.diff` — hardcoded secret + concatenated SQL
- `diffs/logic.diff` — inverted stock condition
- `diffs/style.diff` — `tmp` / `data1` names

Use with:

```bash
npm run gandalf -- --dry-run --diff examples/synthetic-app/diffs/security.diff
```
