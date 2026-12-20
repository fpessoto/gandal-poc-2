import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { ConfigError } from "../errors.js";
import { computeConfigHash, computeSkillVersion } from "./hash.js";
import {
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  gandalfConfigSchema,
  type GandalfConfig,
  type LoadedAgentConfig,
  type LoadedSkill,
  type LlmProviderName,
} from "./schema.js";

export interface LoadConfigOptions {
  repoRoot?: string;
  configPath?: string;
  env?: NodeJS.ProcessEnv;
}

export async function loadAgentConfig(
  options: LoadConfigOptions = {},
): Promise<LoadedAgentConfig> {
  const repoRoot = path.resolve(options.repoRoot ?? process.cwd());
  const configPath = path.resolve(
    options.configPath ?? path.join(repoRoot, ".agents", "gandalf.yaml"),
  );
  const agentsDir = path.dirname(configPath);
  const env = options.env ?? process.env;

  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch (error) {
    throw new ConfigError(
      `Unable to read agent manifest at ${configPath}: ${stringifyError(error)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch (error) {
    throw new ConfigError(`Invalid YAML in ${configPath}: ${stringifyError(error)}`);
  }

  const result = gandalfConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new ConfigError(
      `Invalid .agents/gandalf.yaml: ${result.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ")}`,
    );
  }

  const config = applyEnvOverrides(result.data, env);
  const skills = await loadSkills(agentsDir, config);

  return {
    config,
    skills,
    configHash: computeConfigHash(config, skills),
    skillVersion: computeSkillVersion(skills),
    configPath,
    agentsDir,
  };
}

function applyEnvOverrides(config: GandalfConfig, env: NodeJS.ProcessEnv): GandalfConfig {
  const providerOverride = env.GANDALF_PROVIDER?.trim();
  const modelOverride = env.GANDALF_MODEL?.trim() || env.LLM_MODEL?.trim();

  let provider = config.provider ?? DEFAULT_PROVIDER;
  if (providerOverride) {
    if (providerOverride !== "gemini" && providerOverride !== "openai-compatible") {
      throw new ConfigError(
        `Unsupported GANDALF_PROVIDER "${providerOverride}". Use gemini or openai-compatible.`,
      );
    }
    provider = providerOverride;
  }

  return {
    ...config,
    provider: provider as LlmProviderName,
    model: modelOverride || config.model || DEFAULT_MODEL,
  };
}

async function loadSkills(agentsDir: string, config: GandalfConfig): Promise<LoadedSkill[]> {
  const skills: LoadedSkill[] = [];

  for (const stage of config.stages) {
    const skillPath = path.resolve(agentsDir, stage.skill);
    if (!skillPath.startsWith(agentsDir + path.sep) && skillPath !== agentsDir) {
      throw new ConfigError(`Skill path escapes .agents/: ${stage.skill}`);
    }

    let content: string;
    try {
      content = await readFile(skillPath, "utf8");
    } catch (error) {
      throw new ConfigError(
        `Unable to read skill for stage "${stage.id}" at ${skillPath}: ${stringifyError(error)}`,
      );
    }

    skills.push({
      id: stage.id,
      path: stage.skill,
      content,
      role: stage.role,
    });
  }

  return skills;
}

function stringifyError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
