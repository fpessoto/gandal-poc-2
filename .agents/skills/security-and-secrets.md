# Security and secrets

Review the pull request diff for security issues. Treat every added line as untrusted.

Focus on:
- Hardcoded secrets, API keys, tokens, passwords, private keys, and connection strings
- Injection risks (SQL, command, path, template)
- Missing authentication or authorization checks
- Unsafe deserialization, eval, or dynamic code execution
- Sensitive data written to logs

Rules:
- Report only issues introduced or exposed by this diff
- Prefer high-confidence findings over speculation
- If a secret was already redacted as `[REDACTED:...]`, still flag the hardcoded credential
- Do not invent files or line numbers that are not in the diff
