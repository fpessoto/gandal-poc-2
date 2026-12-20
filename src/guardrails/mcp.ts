import { PolicyError } from "../errors.js";

/**
 * Internal MCP / tool registry approved by the platform core.
 * Repos may only request IDs that exist here. The PoC ships an empty
 * catalog: reviews run without tools until an MCP is explicitly registered.
 */
export const INTERNAL_MCP_REGISTRY: readonly string[] = [];

export interface McpPolicyResult {
  requested: string[];
  approved: string[];
}

export function validateMcpAllowlist(
  requested: readonly string[],
  repoAllowed: readonly string[],
  registry: readonly string[] = INTERNAL_MCP_REGISTRY,
): McpPolicyResult {
  const registrySet = new Set(registry);
  const repoSet = new Set(repoAllowed);
  const approved: string[] = [];
  const rejected: string[] = [];

  for (const id of requested) {
    const inRegistry = registrySet.has(id);
    const allowedByRepo = repoSet.has(id);
    if (inRegistry && allowedByRepo) {
      approved.push(id);
    } else {
      rejected.push(id);
    }
  }

  if (rejected.length > 0) {
    throw new PolicyError(
      `MCP/tool allowlist rejected unapproved IDs: ${rejected.join(", ")}. ` +
        `Registry=[${registry.join(", ") || "empty"}] repoAllowed=[${repoAllowed.join(", ") || "empty"}].`,
    );
  }

  return { requested: [...requested], approved };
}

export function requestedMcpsFromConfig(allowedMcps: readonly string[]): string[] {
  return [...allowedMcps];
}
