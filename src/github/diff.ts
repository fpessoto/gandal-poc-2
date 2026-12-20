import type { Finding } from "../llm/schema.js";

export type DiffSide = "LEFT" | "RIGHT";

export interface DiffLine {
  path: string;
  side: DiffSide;
  line: number;
  kind: "add" | "delete" | "context";
  content: string;
  hunkId: number;
}

export interface CommentAnchor {
  path: string;
  line: number;
  side: "RIGHT";
  startLine?: number;
  startSide?: "RIGHT";
  originalLines: string[];
}

interface ParsedFile {
  path: string;
  lines: DiffLine[];
}

export interface ParsedDiff {
  files: ParsedFile[];
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseUnifiedDiff(diff: string): ParsedDiff {
  const files: ParsedFile[] = [];
  let current: ParsedFile | undefined;
  let oldLine = 0;
  let newLine = 0;
  let hunkId = 0;
  let inHunk = false;

  for (const rawLine of diff.split(/\r?\n/)) {
    if (rawLine.startsWith("diff --git ")) {
      current = undefined;
      inHunk = false;
      continue;
    }

    if (rawLine.startsWith("+++ ")) {
      const path = normalizeDiffPath(rawLine.slice(4));
      if (!path) {
        current = undefined;
        inHunk = false;
        continue;
      }
      current = files.find((file) => file.path === path);
      if (!current) {
        current = { path, lines: [] };
        files.push(current);
      }
      inHunk = false;
      continue;
    }

    const hunk = rawLine.match(HUNK_HEADER);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[3]);
      hunkId += 1;
      inHunk = true;
      continue;
    }

    if (!current || !inHunk) {
      continue;
    }

    if (rawLine.startsWith("\\")) {
      continue;
    }

    const marker = rawLine[0];
    const content = rawLine.slice(1);

    if (marker === "+") {
      current.lines.push({
        path: current.path,
        side: "RIGHT",
        line: newLine,
        kind: "add",
        content,
        hunkId,
      });
      newLine += 1;
      continue;
    }

    if (marker === "-") {
      current.lines.push({
        path: current.path,
        side: "LEFT",
        line: oldLine,
        kind: "delete",
        content,
        hunkId,
      });
      oldLine += 1;
      continue;
    }

    if (marker === " " || rawLine.length === 0) {
      const contextContent = marker === " " ? content : rawLine;
      current.lines.push({
        path: current.path,
        side: "RIGHT",
        line: newLine,
        kind: "context",
        content: contextContent,
        hunkId,
      });
      oldLine += 1;
      newLine += 1;
    }
  }

  return { files };
}

export function resolveCommentAnchor(diff: ParsedDiff, finding: Finding): CommentAnchor | undefined {
  const file = resolveDiffFile(diff, finding.file);
  if (!file || finding.line <= 0) {
    return undefined;
  }

  const startLine = finding.line;
  const endLine = finding.endLine && finding.endLine >= startLine ? finding.endLine : startLine;
  const start = findRightLine(file, startLine);
  const end = findRightLine(file, endLine);
  if (!start || !end || start.hunkId !== end.hunkId) {
    return undefined;
  }

  const originalLines: string[] = [];
  for (let line = startLine; line <= endLine; line += 1) {
    const match = findRightLine(file, line);
    if (!match || match.hunkId !== start.hunkId) {
      return undefined;
    }
    originalLines.push(match.content);
  }

  const anchor: CommentAnchor = {
    path: file.path,
    line: endLine,
    side: "RIGHT",
    originalLines,
  };

  if (startLine !== endLine) {
    anchor.startLine = startLine;
    anchor.startSide = "RIGHT";
  }

  return anchor;
}

export function resolveDiffFile(diff: ParsedDiff, findingFile: string): ParsedFile | undefined {
  const normalized = normalizeFindingPath(findingFile);
  const exact = diff.files.find((file) => file.path === normalized);
  if (exact) {
    return exact;
  }

  const suffixMatches = diff.files.filter(
    (file) => file.path.endsWith(`/${normalized}`) || normalized.endsWith(`/${file.path}`),
  );
  return suffixMatches.length === 1 ? suffixMatches[0] : undefined;
}

function findRightLine(file: ParsedFile, line: number): DiffLine | undefined {
  return file.lines.find((entry) => entry.side === "RIGHT" && entry.line === line);
}

export function normalizeDiffPath(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/dev/null") {
    return undefined;
  }
  return trimmed.replace(/^[ab]\//, "");
}

export function normalizeFindingPath(raw: string): string {
  return raw.trim().replace(/^\.\//, "").replace(/^[ab]\//, "");
}
