import { describe, expect, it } from "vitest";
import { redactSecrets } from "../src/guardrails/dlp.js";

describe("DLP secret redaction", () => {
  it("redacts AWS keys, JWTs, PEM blocks, bearer tokens, API keys, and emails", () => {
    const input = [
      "aws=AKIAIOSFODNN7EXAMPLE",
      "jwt=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart",
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz",
      "api_key = 'synthetic_live_key_9f3a2c1b0d8e7f6a'",
      "contact=dev.synthetic@examplecorp.test",
      "-----BEGIN PRIVATE KEY-----",
      "MIIBOgIBAAJBAKj example synthetic key material",
      "-----END PRIVATE KEY-----",
    ].join("\n");

    const result = redactSecrets(input, true);

    expect(result.redactionCount).toBeGreaterThanOrEqual(6);
    expect(result.text).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(result.text).not.toContain("dev.synthetic@examplecorp.test");
    expect(result.text).not.toContain("synthetic_live_key_9f3a2c1b0d8e7f6a");
    expect(result.text).toContain("[REDACTED:AWS_ACCESS_KEY]");
    expect(result.text).toContain("[REDACTED:EMAIL]");
    expect(result.text).toContain("[REDACTED:PEM_PRIVATE_KEY]");
  });

  it("leaves the diff unchanged when redaction is disabled", () => {
    const input = "api_key = 'synthetic_live_key_9f3a2c1b0d8e7f6a'";
    const result = redactSecrets(input, false);
    expect(result.text).toBe(input);
    expect(result.redactionCount).toBe(0);
  });
});
