import { describe, expect, it } from "vitest";
import { extractIssueReferences } from "../src/review/tickets.js";
import { fallbackIntentBrief } from "../src/review/intent.js";

describe("ticket and issue reference extraction", () => {
  it("extracts Fixes, Closes, Resolves, and bare issue references", () => {
    expect(extractIssueReferences("Fixes #123")).toEqual([{ number: 123 }]);
    expect(extractIssueReferences("Closes #45 and Resolves #45")).toEqual([{ number: 45 }]);
    expect(extractIssueReferences("See #9 for the acceptance criteria.")).toEqual([{ number: 9 }]);
    expect(extractIssueReferences("Implements owner/repo#77")).toEqual([
      { owner: "owner", repo: "repo", number: 77 },
    ]);
    expect(
      extractIssueReferences("https://github.com/fpessoto/gandal-poc-2/issues/12"),
    ).toEqual([{ owner: "fpessoto", repo: "gandal-poc-2", number: 12 }]);
  });

  it("returns an empty list when no issue is linked", () => {
    expect(extractIssueReferences("Tighten the stock guard without a ticket.")).toEqual([]);
    expect(extractIssueReferences("")).toEqual([]);
  });

  it("skips the current pull request number", () => {
    expect(extractIssueReferences("Follow-up to #3", { skipNumber: 3 })).toEqual([]);
  });

  it("falls back to title and body when no ticket is linked", () => {
    const brief = fallbackIntentBrief({
      title: "Guard reserve against underflow",
      body: "Keep quantity non-negative.",
    });
    expect(brief.intent).toContain("Guard reserve against underflow");
    expect(brief.mismatchNotes).toMatch(/No linked GitHub issue/i);
  });
});
