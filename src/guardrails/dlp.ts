export interface RedactionHit {
  kind: string;
  count: number;
}

export interface RedactionResult {
  text: string;
  redactionCount: number;
  hits: RedactionHit[];
}

interface Pattern {
  kind: string;
  regex: RegExp;
  replace: string;
}

const PATTERNS: Pattern[] = [
  {
    kind: "pem_private_key",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: "[REDACTED:PEM_PRIVATE_KEY]",
  },
  {
    kind: "jwt",
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: "[REDACTED:JWT]",
  },
  {
    kind: "aws_access_key",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replace: "[REDACTED:AWS_ACCESS_KEY]",
  },
  {
    kind: "aws_secret_key",
    regex:
      /\b(?:aws_secret_access_key|AWS_SECRET_ACCESS_KEY|secretAccessKey)\s*[:=]\s*['"]?[A-Za-z0-9/+=]{40}['"]?/g,
    replace: "[REDACTED:AWS_SECRET_KEY]",
  },
  {
    kind: "github_token",
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replace: "[REDACTED:GITHUB_TOKEN]",
  },
  {
    kind: "bearer_token",
    regex: /\bBearer\s+[A-Za-z0-9._\-+=\/]{12,}\b/gi,
    replace: "[REDACTED:BEARER_TOKEN]",
  },
  {
    kind: "generic_api_key",
    regex:
      /\b(?:api[_-]?key|apikey|access[_-]?token|secret[_-]?key|client[_-]?secret|auth[_-]?token)\s*[:=]\s*['"]?[A-Za-z0-9_\-./+=]{12,}['"]?/gi,
    replace: "[REDACTED:API_KEY]",
  },
  {
    kind: "slack_token",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    replace: "[REDACTED:SLACK_TOKEN]",
  },
  {
    kind: "google_api_key",
    regex: /\bAIza[0-9A-Za-z\-_]{20,}\b/g,
    replace: "[REDACTED:GOOGLE_API_KEY]",
  },
  {
    kind: "email",
    regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    replace: "[REDACTED:EMAIL]",
  },
];

export function redactSecrets(input: string, enabled = true): RedactionResult {
  if (!enabled) {
    return { text: input, redactionCount: 0, hits: [] };
  }

  let text = input;
  const hits: RedactionHit[] = [];
  let redactionCount = 0;

  for (const pattern of PATTERNS) {
    const matches = text.match(pattern.regex);
    const count = matches?.length ?? 0;
    if (count > 0) {
      text = text.replace(pattern.regex, pattern.replace);
      hits.push({ kind: pattern.kind, count });
      redactionCount += count;
    }
  }

  return { text, redactionCount, hits };
}
