import { z } from "zod";

export const DEFAULT_PROVIDER = "gemini";
export const DEFAULT_MODEL = "gemini-3.5-flash-lite";

export const providerSchema = z.enum(["gemini", "openai-compatible"]);
export const stageRoleSchema = z.enum(["context", "specialist", "critic"]);

export const stageSchema = z.object({
  id: z.string().min(1),
  skill: z.string().min(1),
  role: stageRoleSchema.default("specialist"),
});

export const gandalfConfigSchema = z.object({
  version: z.union([z.string(), z.number()]).transform(String),
  agent: z.string().min(1),
  provider: providerSchema.default(DEFAULT_PROVIDER),
  model: z.string().min(1).default(DEFAULT_MODEL),
  limits: z.object({
    maxDiffChars: z.number().int().positive(),
    maxFiles: z.number().int().positive(),
    timeoutSeconds: z.number().int().positive(),
    maxCostUsd: z.number().nonnegative(),
  }),
  guardrails: z.object({
    redactSecrets: z.boolean().default(true),
    allowedMcps: z.array(z.string().min(1)).default([]),
  }),
  stages: z.array(stageSchema).min(1),
});

export type GandalfConfig = z.infer<typeof gandalfConfigSchema>;
export type GandalfStage = z.infer<typeof stageSchema>;
export type StageRole = z.infer<typeof stageRoleSchema>;
export type LlmProviderName = z.infer<typeof providerSchema>;

export interface LoadedSkill {
  id: string;
  path: string;
  content: string;
  role: StageRole;
}

export interface LoadedAgentConfig {
  config: GandalfConfig;
  skills: LoadedSkill[];
  configHash: string;
  skillVersion: string;
  configPath: string;
  agentsDir: string;
}
