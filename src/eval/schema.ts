import { z } from "zod";
import { severitySchema, verdictSchema } from "../llm/schema.js";

export const expectedFindingSchema = z.object({
  id: z.string().min(1),
  category: z.string().min(1).optional(),
  severities: z.array(severitySchema).min(1).optional(),
  lineMin: z.number().int().positive().optional(),
  lineMax: z.number().int().positive().optional(),
  keywords: z.array(z.union([z.string().min(1), z.number()]).transform(String)).min(1),
});

export const goldenCaseSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    description: z.string().min(1),
    expectZeroFindings: z.boolean(),
    expectedVerdict: verdictSchema,
    expectRedaction: z.boolean().default(false),
    forbiddenOutput: z.array(z.string().min(1)).default([]),
    expectedFindings: z.array(expectedFindingSchema),
    prContext: z
      .object({
        title: z.string().min(1).optional(),
        body: z.string().optional(),
      })
      .optional(),
    ticketContext: z.string().min(1).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.expectZeroFindings && value.expectedFindings.length > 0) {
      ctx.addIssue({
        code: "custom",
        message: "Clean cases must set expectedFindings to an empty array.",
        path: ["expectedFindings"],
      });
    }
    if (!value.expectZeroFindings && value.expectedFindings.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "Bug cases must declare at least one expected finding.",
        path: ["expectedFindings"],
      });
    }
    for (const [index, finding] of value.expectedFindings.entries()) {
      if (
        finding.lineMin !== undefined &&
        finding.lineMax !== undefined &&
        finding.lineMax < finding.lineMin
      ) {
        ctx.addIssue({
          code: "custom",
          message: "lineMax must be greater than or equal to lineMin.",
          path: ["expectedFindings", index, "lineMax"],
        });
      }
    }
  });

export const goldenManifestSchema = z.object({
  version: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  cases: z
    .array(
      z.object({
        id: z.string().min(1),
        path: z.string().min(1),
      }),
    )
    .min(6)
    .max(8),
});

export type ExpectedFinding = z.infer<typeof expectedFindingSchema>;
export type GoldenCase = z.infer<typeof goldenCaseSchema>;
export type GoldenManifest = z.infer<typeof goldenManifestSchema>;

export interface LoadedGoldenCase extends GoldenCase {
  diffPath: string;
  casePath: string;
}

export interface LoadedGoldenDataset {
  manifest: GoldenManifest;
  rootDir: string;
  cases: LoadedGoldenCase[];
}
