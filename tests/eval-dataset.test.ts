import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadGoldenDataset } from "../src/eval/dataset.js";
import { goldenCaseSchema, goldenManifestSchema } from "../src/eval/schema.js";

const repoRoot = path.resolve(import.meta.dirname, "..");
const datasetDir = path.join(repoRoot, "evals/golden-dataset");

describe("golden dataset schema", () => {
  it("loads the versioned dataset with bug and clean cases", async () => {
    const dataset = await loadGoldenDataset(datasetDir);

    expect(dataset.manifest.version).toBe("1.0.0");
    expect(dataset.cases.length).toBeGreaterThanOrEqual(6);
    expect(dataset.cases.length).toBeLessThanOrEqual(8);
    expect(dataset.cases.filter((entry) => entry.expectZeroFindings).length).toBeGreaterThanOrEqual(2);
    expect(dataset.cases.some((entry) => entry.id === "hardcoded-api-key")).toBe(true);
    expect(dataset.cases.some((entry) => entry.id === "sql-injection")).toBe(true);
    expect(dataset.cases.some((entry) => entry.id === "stock-underflow")).toBe(true);
    expect(dataset.cases.some((entry) => entry.id === "magic-threshold")).toBe(true);
    expect(dataset.cases.some((entry) => entry.id === "empty-catch")).toBe(true);
  });

  it("rejects a clean case that still lists expected findings", () => {
    const result = goldenCaseSchema.safeParse({
      id: "broken-clean",
      title: "Broken clean case",
      description: "A clean case cannot expect findings.",
      expectZeroFindings: true,
      expectedVerdict: "approve",
      expectedFindings: [
        {
          id: "unexpected",
          keywords: ["bug"],
        },
      ],
    });

    expect(result.success).toBe(false);
  });

  it("rejects a manifest with too few cases", () => {
    const result = goldenManifestSchema.safeParse({
      version: "1.0.0",
      name: "tiny",
      description: "Too small",
      cases: [{ id: "only-one", path: "cases/only-one" }],
    });

    expect(result.success).toBe(false);
  });
});
