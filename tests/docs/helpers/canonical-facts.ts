export const IGNORE_BLOCK =
  /<!--\s*canonical-facts:ignore-start([^>]*)-->[\s\S]*?<!--\s*canonical-facts:ignore-end\s*-->/g;

export function currentProse(doc: string): string {
  return doc.replace(IGNORE_BLOCK, "\n");
}

export function ignoreMarkers(doc: string): string[] {
  return [...doc.matchAll(IGNORE_BLOCK)].map((m) => m[1].trim());
}

export function matchAll(text: string, patterns: readonly RegExp[]): string[] {
  const hits: string[] = [];
  for (const re of patterns) {
    for (const m of text.matchAll(new RegExp(re.source, re.flags))) {
      hits.push(m[0].replace(/\s+/g, " ").trim());
    }
  }
  return hits;
}
