import { readFileSync } from "node:fs";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";

export type ReceiptFontRole = "sans" | "sansBold" | "mono" | "serifBold";

export const RECEIPT_FONT_FILES: Readonly<Record<ReceiptFontRole, string>> = {
  sans: "DejaVuSans.ttf",
  sansBold: "DejaVuSans-Bold.ttf",
  mono: "DejaVuSansMono.ttf",
  serifBold: "DejaVuSerif-Bold.ttf",
};

export const RECEIPT_FONT_DIR = "lib/billing/fonts";

export function receiptFontPath(role: ReceiptFontRole): string {
  return join(process.cwd(), RECEIPT_FONT_DIR, RECEIPT_FONT_FILES[role]);
}

const byteCache = new Map<ReceiptFontRole, Buffer>();

export function loadReceiptFontBytes(role: ReceiptFontRole): Buffer {
  const cached = byteCache.get(role);
  if (cached) return cached;
  const bytes = readFileSync(receiptFontPath(role));
  byteCache.set(role, bytes);
  return bytes;
}

type FontkitFont = { hasGlyphForCodePoint(codePoint: number): boolean };
const fontkitCache = new Map<ReceiptFontRole, FontkitFont>();

function fontkitFor(role: ReceiptFontRole): FontkitFont {
  const cached = fontkitCache.get(role);
  if (cached) return cached;
  const font = (
    fontkit as unknown as { create(b: Buffer): FontkitFont }
  ).create(loadReceiptFontBytes(role));
  fontkitCache.set(role, font);
  return font;
}

export class UnsupportedReceiptCharacterError extends Error {
  readonly characters: string[];
  constructor(characters: string[]) {
    super(
      "The receipt contains characters the bundled fonts cannot render: " +
        characters
          .map((c) => `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`)
          .join(", ") +
        ". No PDF was produced and no email was sent.",
    );
    this.name = "UnsupportedReceiptCharacterError";
    this.characters = characters;
  }
}

export function findUnsupportedCharacters(
  text: string,
  role: ReceiptFontRole,
): string[] {
  const font = fontkitFor(role);
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (font.hasGlyphForCodePoint(cp)) continue;
    if (seen.has(ch)) continue;
    seen.add(ch);
    missing.push(ch);
  }
  return missing;
}

export function graphemes(text: string): string[] {
  const Seg = (
    Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string }> } }
  ).Segmenter;
  if (Seg) {
    return [...new Seg("en", { granularity: "grapheme" }).segment(text)].map((s) => s.segment);
  }
  return [...text];
}

const canPrint = (text: string, roles: readonly ReceiptFontRole[]) =>
  roles.every((role) => findUnsupportedCharacters(text, role).length === 0);

export function printableReceiptText(text: string, ...roles: ReceiptFontRole[]): string {
  return graphemes(text)
    .map((cluster) => (canPrint(cluster, ["sans", ...roles]) ? cluster : /^[0-9#*]/.exec(cluster)?.[0] ?? ""))
    .join("").replace(/\s+/g, " ").trim();
}

export function wholeReceiptText(text: string | null): string | null {
  return text !== null && canPrint(text, ["sans"]) ? text : null;
}

export function assertReceiptTextSupported(
  parts: ReadonlyArray<{ text: string; role: ReceiptFontRole }>,
): void {
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    for (const ch of findUnsupportedCharacters(part.text, part.role)) {
      if (seen.has(ch)) continue;
      seen.add(ch);
      missing.push(ch);
    }
  }
  if (missing.length > 0) throw new UnsupportedReceiptCharacterError(missing);
}
