export const GSM7_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
  "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";

export const GSM7_EXTENSION = "\f^{}\\[~]|€";

export const GSM7_SEGMENT_UNITS = 160;

const BASIC = new Set(GSM7_BASIC);
const EXTENSION = new Set(GSM7_EXTENSION);

export function gsm7CharUnits(ch: string): 1 | 2 | null {
  if (BASIC.has(ch)) return 1;
  if (EXTENSION.has(ch)) return 2;
  return null;
}

const UCS2_UNITS = 70;
const MULTIPART = {
  standard: { gsm: 153, unicode: 67 },
  toll_free: { gsm: 152, unicode: 66 },
} as const;
export type SegmentRoute = keyof typeof MULTIPART;

let segments: Intl.Segmenter | undefined;

// Constraint: a GSM escape or Unicode grapheme may move to the next part even when one unit remains.
function joinedParts(pieces: Iterable<number>, capacity: number): number {
  let complete = 0;
  let used = 0;
  for (const width of pieces) {
    if (used && used + width > capacity) {
      complete++;
      used = 0;
    }
    used += width;
    if (used >= capacity) {
      complete += Math.floor(used / capacity);
      used %= capacity;
    }
  }
  return complete + (used ? 1 : 0);
}

function* unicodeWidths(text: string): Iterable<number> {
  segments ??= new Intl.Segmenter("en", { granularity: "grapheme" });
  for (const { segment } of segments.segment(text)) yield segment.length;
}

// Constraint: toll-free multipart limits differ for both supported destinations.
export function smsParts(text: string, route: SegmentRoute = "standard"): number {
  const capacity = MULTIPART[route];
  const units = gsm7Units(text);
  if (units === null) {
    return text.length <= UCS2_UNITS ? 1 : joinedParts(unicodeWidths(text), capacity.unicode);
  }
  if (units <= GSM7_SEGMENT_UNITS) return 1;
  if (units === text.length) return Math.ceil(units / capacity.gsm);
  return joinedParts(Array.from(text, (ch) => gsm7CharUnits(ch) ?? 2), capacity.gsm);
}

export function gsm7Units(text: string): number | null {
  let units = 0;
  for (const ch of text) {
    const u = gsm7CharUnits(ch);
    if (u === null) return null;
    units += u;
  }
  return units;
}
