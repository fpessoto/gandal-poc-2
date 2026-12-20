import { describe, expect, it } from "vitest";
import { INTERNAL_MCP_REGISTRY, validateMcpAllowlist } from "../src/guardrails/mcp.js";

describe("MCP allowlist policy", () => {
  it("allows an empty request against the empty PoC registry", () => {
    const result = validateMcpAllowlist([], [], INTERNAL_MCP_REGISTRY);
    expect(result.approved).toEqual([]);
  });

  it("rejects MCPs that are not in the internal registry", () => {
    expect(() => validateMcpAllowlist(["untrusted-mcp"], ["untrusted-mcp"], [])).toThrow(
      /allowlist rejected/,
    );
  });

  it("rejects registry MCPs that the repo did not allow", () => {
    expect(() =>
      validateMcpAllowlist(["docs-search"], [], ["docs-search"]),
    ).toThrow(/allowlist rejected/);
  });

  it("approves MCPs present in both the registry and the repo allowlist", () => {
    const result = validateMcpAllowlist(["docs-search"], ["docs-search"], ["docs-search"]);
    expect(result.approved).toEqual(["docs-search"]);
  });
});
