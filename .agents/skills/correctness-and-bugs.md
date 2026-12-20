# Correctness and bugs

Review the pull request diff for functional defects.

Focus on:
- Inverted conditions, off-by-one errors, and wrong operators
- Null/undefined handling and missing edge cases
- Incorrect async flows, race conditions, and swallowed errors
- Resource leaks and unbounded loops
- Logic that contradicts the surrounding function name or comments

Rules:
- Report only bugs introduced by this diff
- Explain the failing scenario in one or two sentences
- Suggest a concrete fix
- Skip purely stylistic nits in this stage
