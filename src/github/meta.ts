export const GANDALF_META_PREFIX = "<!-- gandalf-meta:";

export interface GandalfMeta {
  traceId?: string;
  stage?: string;
  category?: string;
}

const META_COMMENT_PATTERN = /<!--\s*gandalf-meta:\s*([^>]*?)-->/i;
const TRACE_URL_PATTERN = /\/traces\/([A-Za-z0-9._~-]+)/g;

export function renderGandalfMeta(meta: GandalfMeta): string | undefined {
  const parts: string[] = [];
  if (meta.traceId?.trim()) {
    parts.push(`traceId=${sanitizeMetaValue(meta.traceId)}`);
  }
  if (meta.stage?.trim()) {
    parts.push(`stage=${sanitizeMetaValue(meta.stage)}`);
  }
  if (meta.category?.trim()) {
    parts.push(`category=${sanitizeMetaValue(meta.category)}`);
  }
  if (parts.length === 0) {
    return undefined;
  }
  return `${GANDALF_META_PREFIX} ${parts.join(" ")} -->`;
}

export function parseGandalfMeta(body: string): GandalfMeta {
  const match = body.match(META_COMMENT_PATTERN);
  if (!match?.[1]) {
    return {};
  }

  const meta: GandalfMeta = {};
  for (const token of match[1].trim().split(/\s+/)) {
    const separator = token.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = token.slice(0, separator).trim();
    const value = token.slice(separator + 1).trim();
    if (!value) {
      continue;
    }
    if (key === "traceId") {
      meta.traceId = value;
    } else if (key === "stage") {
      meta.stage = value;
    } else if (key === "category") {
      meta.category = value;
    }
  }
  return meta;
}

export function extractTraceIdsFromUrls(body: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(TRACE_URL_PATTERN)) {
    const raw = match[1];
    if (!raw) {
      continue;
    }
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      decoded = raw;
    }
    if (!seen.has(decoded)) {
      seen.add(decoded);
      ids.push(decoded);
    }
  }
  return ids;
}

export function extractTraceId(body: string): string | undefined {
  const fromMeta = parseGandalfMeta(body).traceId?.trim();
  if (fromMeta) {
    return fromMeta;
  }
  return extractTraceIdsFromUrls(body)[0];
}

export function extractGandalfTraceContext(body: string): GandalfMeta {
  const meta = parseGandalfMeta(body);
  if (!meta.traceId) {
    const fromUrl = extractTraceIdsFromUrls(body)[0];
    if (fromUrl) {
      meta.traceId = fromUrl;
    }
  }
  return meta;
}

function sanitizeMetaValue(value: string): string {
  return value.trim().replace(/[\s>]+/g, "");
}
