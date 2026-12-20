export interface IssueReference {
  number: number;
  owner?: string;
  repo?: string;
}

const CLOSING_REF =
  /\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+(?:[\w.-]+\/[\w.-]+)?#(\d+)\b/gi;
const BARE_REF = /(?:^|[\s(:,])#(\d+)\b/g;
const QUALIFIED_REF = /\b([\w.-]+)\/([\w.-]+)#(\d+)\b/g;
const ISSUE_URL =
  /https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)\b/gi;

export function extractIssueReferences(
  text: string,
  options: { skipNumber?: number } = {},
): IssueReference[] {
  const found = new Map<string, IssueReference>();

  const add = (reference: IssueReference) => {
    if (!Number.isInteger(reference.number) || reference.number <= 0) {
      return;
    }
    if (options.skipNumber !== undefined && reference.number === options.skipNumber) {
      return;
    }
    const key = `${reference.owner ?? ""}/${reference.repo ?? ""}#${reference.number}`;
    if (!found.has(key)) {
      found.set(key, reference);
    }
  };

  for (const match of text.matchAll(ISSUE_URL)) {
    add({
      owner: match[1],
      repo: match[2],
      number: Number(match[3]),
    });
  }

  for (const match of text.matchAll(QUALIFIED_REF)) {
    add({
      owner: match[1],
      repo: match[2],
      number: Number(match[3]),
    });
  }

  for (const match of text.matchAll(CLOSING_REF)) {
    add({ number: Number(match[1]) });
  }

  for (const match of text.matchAll(BARE_REF)) {
    add({ number: Number(match[1]) });
  }

  return [...found.values()];
}
