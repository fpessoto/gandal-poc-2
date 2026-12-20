import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import {
  goldenCaseSchema,
  goldenManifestSchema,
  type LoadedGoldenCase,
  type LoadedGoldenDataset,
} from "./schema.js";

export async function loadGoldenDataset(rootDir: string): Promise<LoadedGoldenDataset> {
  const resolvedRoot = path.resolve(rootDir);
  const manifestPath = path.join(resolvedRoot, "manifest.yaml");
  const manifest = goldenManifestSchema.parse(await readYaml(manifestPath));
  const cases: LoadedGoldenCase[] = [];
  const seen = new Set<string>();

  for (const entry of manifest.cases) {
    if (seen.has(entry.id)) {
      throw new Error(`Duplicate golden dataset case id: ${entry.id}`);
    }
    seen.add(entry.id);

    const caseDir = path.resolve(resolvedRoot, entry.path);
    if (!caseDir.startsWith(resolvedRoot + path.sep) && caseDir !== resolvedRoot) {
      throw new Error(`Golden dataset case path escapes the dataset root: ${entry.path}`);
    }

    const casePath = path.join(caseDir, "case.yaml");
    const diffPath = path.join(caseDir, "diff.diff");
    const parsed = goldenCaseSchema.parse(await readYaml(casePath));
    if (parsed.id !== entry.id) {
      throw new Error(
        `Golden dataset case id mismatch: manifest has "${entry.id}" but ${casePath} has "${parsed.id}".`,
      );
    }

    await readFile(diffPath, "utf8");
    cases.push({
      ...parsed,
      casePath,
      diffPath,
    });
  }

  const cleanCases = cases.filter((entry) => entry.expectZeroFindings);
  if (cleanCases.length < 2) {
    throw new Error("Golden dataset must include at least two clean cases with zero expected findings.");
  }

  return { manifest, rootDir: resolvedRoot, cases };
}

async function readYaml(filePath: string): Promise<unknown> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    throw new Error(
      `Unable to read ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  try {
    return parseYaml(raw) as unknown;
  } catch (error) {
    throw new Error(
      `Invalid YAML in ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
