import { COMMENT_MARKER } from "../github/comment.js";
import { FINDING_MARKER } from "../github/inline-comment.js";
import type { CollectedComment, CollectedReaction } from "./collect.js";

export const DRY_RUN_REPO = "fpessoto/gandal-poc-2";
export const DRY_RUN_PR = 3;
export const DRY_RUN_TRACE_FROM_URL = "ba27166d8c20619e942f380d75fb3e32";
export const DRY_RUN_TRACE_FROM_META = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

export function dryRunFeedbackFixture(): {
  comments: CollectedComment[];
  reactions: CollectedReaction[];
} {
  const comments: CollectedComment[] = [
    {
      id: "review-101",
      kind: "review",
      body: [
        COMMENT_MARKER,
        "## Gandalf 2.0 — Code Review",
        "",
        "| Trace | [View trace in Langfuse](https://langfuse.example/project/proj_123/traces/" +
          DRY_RUN_TRACE_FROM_URL +
          ") |",
      ].join("\n"),
      url: "https://github.com/fpessoto/gandal-poc-2/pull/3#pullrequestreview-101",
      repo: DRY_RUN_REPO,
      prNumber: DRY_RUN_PR,
    },
    {
      id: "201",
      kind: "review-comment",
      body: [
        FINDING_MARKER,
        "<!-- gandalf-meta: traceId=" + DRY_RUN_TRACE_FROM_META + " stage=security category=security -->",
        "**Critical** · `security`",
        "",
        "**Hardcoded credential detected**",
      ].join("\n"),
      url: "https://github.com/fpessoto/gandal-poc-2/pull/3#discussion_r201",
      repo: DRY_RUN_REPO,
      prNumber: DRY_RUN_PR,
      parentTraceId: DRY_RUN_TRACE_FROM_URL,
    },
    {
      id: "202",
      kind: "review-comment",
      body: [
        FINDING_MARKER,
        "**High** · `correctness`",
        "",
        "**Silent stock underflow**",
      ].join("\n"),
      url: "https://github.com/fpessoto/gandal-poc-2/pull/3#discussion_r202",
      repo: DRY_RUN_REPO,
      prNumber: DRY_RUN_PR,
      parentTraceId: DRY_RUN_TRACE_FROM_URL,
    },
    {
      id: "issue-301",
      kind: "issue-comment",
      body: "Looks unrelated to Gandalf.",
      url: "https://github.com/fpessoto/gandal-poc-2/pull/3#issuecomment-301",
      repo: DRY_RUN_REPO,
      prNumber: DRY_RUN_PR,
    },
    {
      id: "issue-302",
      kind: "issue-comment",
      body: [
        COMMENT_MARKER,
        "## Gandalf 2.0 — Code Review",
        "",
        "| Trace | [View trace in Langfuse](https://langfuse.example/project/proj_123/traces/" +
          DRY_RUN_TRACE_FROM_URL +
          ") |",
      ].join("\n"),
      url: "https://github.com/fpessoto/gandal-poc-2/pull/3#issuecomment-302",
      repo: DRY_RUN_REPO,
      prNumber: DRY_RUN_PR,
    },
  ];

  const reactions: CollectedReaction[] = [
    {
      id: "9001",
      commentId: "issue-302",
      content: "+1",
      userLogin: "reviewer-a",
    },
    {
      id: "9002",
      commentId: "201",
      content: "-1",
      userLogin: "reviewer-b",
    },
    {
      id: "9003",
      commentId: "202",
      content: "+1",
      userLogin: "reviewer-c",
    },
    {
      id: "9004",
      commentId: "issue-301",
      content: "+1",
      userLogin: "reviewer-d",
    },
    {
      id: "9005",
      commentId: "201",
      content: "laugh",
      userLogin: "reviewer-e",
    },
  ];

  return { comments, reactions };
}
