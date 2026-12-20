# Context and intent

Read the pull request title, body, and any linked ticket or GitHub issue before specialist review begins.

Write every field in natural, clear English.

Produce a concise structured intent brief:
- What this change is supposed to implement
- Key acceptance criteria and invariants the diff must preserve
- Whether the diff matches the stated intent
- Linked ticket or issue references, when they exist

Rules:
- Use the pull request title and body as the primary source of intent
- When a linked ticket or issue is provided, treat its title and body as acceptance criteria
- If no ticket is linked, infer intent from the pull request title, body, and diff, and say that no ticket was available
- Do not invent product requirements that are not in the title, body, ticket, or diff
- Do not raise code-review findings in this stage
- Keep the brief short enough to pass unchanged to later stages
- Call out mismatches when the diff appears to implement something other than the stated intent
