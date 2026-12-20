# Maintainability

Review the pull request diff for maintainability issues that will slow the next engineer down.

Focus on:
- Unclear names, duplicated logic, and dead code
- Functions doing too many things
- Missing types at module boundaries
- Comments that restate the code instead of explaining intent
- Inconsistent error handling

Rules:
- Keep this stage quieter than security and correctness
- Flag only issues that are worth changing in this PR
- Prefer a short suggestion over a lecture
