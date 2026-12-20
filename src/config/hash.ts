import { createHash } from "node:crypto";
import type { GandalfConfig, LoadedSkill } from "./schema.js";

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function canonicalize(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortValue);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    const sorted: Record<string, unknown> = {};
    for (const [key, nested] of entries) {
      sorted[key] = sortValue(nested);
    }
    return sorted;
  }
  return value;
}

export function computeConfigHash(config: GandalfConfig, skills: LoadedSkill[]): string {
  return sha256Hex(
    canonicalize({
      config,
      skills: skills.map((skill) => ({
        id: skill.id,
        path: skill.path,
        role: skill.role,
        content: skill.content,
      })),
    }),
  );
}

export function computeSkillVersion(skills: LoadedSkill[]): string {
  const payload = skills
    .map((skill) => `${skill.id}\n${skill.role}\n${skill.path}\n${skill.content}`)
    .join("\n---\n");
  return sha256Hex(payload);
}
