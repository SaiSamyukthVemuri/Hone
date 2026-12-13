import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { ReceiptDocument } from "@/lib/billing/receipt-document";
import {
  assertReceiptTextSupported,
  loadReceiptFontBytes,
  type ReceiptFontRole,
} from "@/lib/billing/receipt-fonts";

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 56;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;

const INK = rgb(0.039, 0.039, 0.039);
const MUTED = rgb(0.42, 0.42, 0.42);
const FAINT = rgb(0.604, 0.604, 0.604);
const RULE = rgb(0.898, 0.886, 0.855);

export async function renderReceiptCollectionPdf(receipts: readonly ReceiptDocument[]): Promise<Uint8Array> {
  const collection = await PDFDocument.create();
  collection.setTitle("Selected payment receipts");
  collection.setProducer("Hone");
  for (const receipt of receipts) {
    const source = await PDFDocument.load(await renderReceiptPdf(receipt));
    for (const page of await collection.copyPages(source, source.getPageIndices())) collection.addPage(page);
  }
  return collection.save();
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

export function splitOversizedToken(
  token: string,
  font: PDFFont,
  size: number,
  maxWidth: number,
): string[] {
  const chunks: string[] = [];
  let chunk = "";
  for (const cluster of graphemes(token)) {
    const candidate = chunk + cluster;
    if (chunk && font.widthOfTextAtSize(candidate, size) > maxWidth) {
      chunks.push(chunk);
      chunk = cluster;
    } else {
      chunk = candidate;
    }
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

export const NON_BREAKING_SPACES = [
  "\u00A0",
  "\u2007",
  "\u202F",
  "\u2060",
  "\uFEFF",
] as const;

const BREAKABLE_WS = new RegExp(
  `(?:(?!${NON_BREAKING_SPACES.map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("|")})\\s)+`,
);

function tokenizeForWrap(text: string): Array<{ ws: string; word: string }> {
  const out: Array<{ ws: string; word: string }> = [];
  let i = 0;
  while (i < text.length) {
    const wsMatch = BREAKABLE_WS.exec(text.slice(i));
    let ws = "";
    if (wsMatch && wsMatch.index === 0) {
      ws = wsMatch[0];
      i += ws.length;
    }
    let word = "";
    while (i < text.length) {
      const rest = text.slice(i);
      const m = BREAKABLE_WS.exec(rest);
      if (m && m.index === 0) break;
      word += text[i];
      i += 1;
    }
    if (ws || word) out.push({ ws, word });
  }
  return out;
}

export function wrapReceiptText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const tokens = tokenizeForWrap(text).filter((t) => t.word.length > 0 || t.ws.length > 0);
  if (tokens.length === 0) return [""];
  const lines: string[] = [];
  let line = "";
  for (const { ws, word } of tokens) {
    if (!word) continue;
    const pieces =
      font.widthOfTextAtSize(word, size) > maxWidth
        ? splitOversizedToken(word, font, size, maxWidth)
        : [word];
    for (const [index, piece] of pieces.entries()) {
      const gap = index === 0 ? ws : "";
      const candidate = line ? `${line}${gap}${piece}` : `${gap}${piece}`;
      if (!line || font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        line = candidate;
      } else {
        lines.push(line);
        line = piece;
      }
    }
  }
  if (line) lines.push(line);
  return lines;
}

type Cursor = { page: PDFPage; y: number };

function ensureRoom(pdf: PDFDocument, cur: Cursor, needed: number): void {
  if (cur.y - needed >= MARGIN) return;
  cur.page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  cur.y = PAGE_HEIGHT - MARGIN;
}

function drawParagraph(
  pdf: PDFDocument,
  cur: Cursor,
  text: string,
  font: PDFFont,
  size: number,
  color: ReturnType<typeof rgb>,
  leading: number,
): void {
  for (const line of wrapReceiptText(text, font, size, CONTENT_WIDTH)) {
    ensureRoom(pdf, cur, leading);
    cur.page.drawText(line, { x: MARGIN, y: cur.y, size, font, color });
    cur.y -= leading;
  }
}

// Constraint: reject rather than return a partial PDF; never send a receipt email without it.
export async function renderReceiptPdf(doc: ReceiptDocument): Promise<Uint8Array> {
  assertReceiptTextSupported([
    { text: doc.studioDisplayName, role: "serifBold" },
    { text: doc.pdfHeading, role: "sansBold" },
    { text: doc.pdfFooter, role: "sans" },
    { text: doc.greeting, role: "sans" },
    { text: doc.lead, role: "sans" },
    { text: doc.taxDisclaimer, role: "sans" },
    { text: doc.supportLine, role: "sans" },
    { text: doc.platformNote ?? "", role: "sans" },
    { text: doc.contact?.line ?? "", role: "sans" },
    ...doc.detailRows.flatMap((r) => [
      { text: `${r.label}:`, role: "sansBold" as ReceiptFontRole },
      { text: r.value, role: (r.monospace ? "mono" : "sans") as ReceiptFontRole },
    ]),
    { text: doc.pdfTitle, role: "sans" },
    { text: doc.subject, role: "sans" },
  ]);

  const pdf = await PDFDocument.create();

  pdf.registerFontkit(fontkit);
  const embed = (role: ReceiptFontRole) =>
    pdf.embedFont(loadReceiptFontBytes(role), { subset: true });
  const sans = await embed("sans");
  const sansBold = await embed("sansBold");
  const serifBold = await embed("serifBold");
  const mono = await embed("mono");

  pdf.setTitle(doc.pdfTitle);
  pdf.setSubject(doc.subject);
  pdf.setProducer("Hone");
  pdf.setCreator("Hone");
  pdf.setCreationDate(doc.issuedAt);
  pdf.setModificationDate(doc.issuedAt);

  const cur: Cursor = {
    page: pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]),
    y: PAGE_HEIGHT - MARGIN,
  };

  drawParagraph(pdf, cur, doc.studioDisplayName, serifBold, 24, INK, 30);
  cur.y -= 6;

  drawParagraph(pdf, cur, doc.pdfHeading, sansBold, 13, MUTED, 20);
  cur.y -= 14;

  drawParagraph(pdf, cur, doc.greeting, sans, 12, INK, 20);
  cur.y -= 4;
  drawParagraph(pdf, cur, doc.lead, sans, 11, MUTED, 17);
  cur.y -= 14;

  ensureRoom(pdf, cur, 24);
  cur.page.drawLine({
    start: { x: MARGIN, y: cur.y },
    end: { x: PAGE_WIDTH - MARGIN, y: cur.y },
    thickness: 1,
    color: RULE,
  });
  cur.y -= 20;

  const labelWidth = Math.max(
    ...doc.detailRows.map((r) => sansBold.widthOfTextAtSize(`${r.label}:`, 11)),
  );
  for (const row of doc.detailRows) {
    ensureRoom(pdf, cur, 20);
    const label = `${row.label}:`;
    cur.page.drawText(label, { x: MARGIN, y: cur.y, size: 11, font: sansBold, color: INK });
    const valueFont = row.monospace ? mono : sans;
    const valueX = MARGIN + labelWidth + 8;
    const valueLines = wrapReceiptText(
      row.value,
      valueFont,
      11,
      CONTENT_WIDTH - (labelWidth + 8),
    );
    for (const [i, line] of valueLines.entries()) {
      if (i > 0) {
        cur.y -= 15;
        ensureRoom(pdf, cur, 15);
      }
      cur.page.drawText(line, { x: valueX, y: cur.y, size: 11, font: valueFont, color: INK });
    }
    cur.y -= 20;
  }

  ensureRoom(pdf, cur, 12);
  cur.page.drawLine({
    start: { x: MARGIN, y: cur.y + 6 },
    end: { x: PAGE_WIDTH - MARGIN, y: cur.y + 6 },
    thickness: 1,
    color: RULE,
  });
  cur.y -= 18;

  if (doc.contact) {
    drawParagraph(pdf, cur, doc.contact.line, sans, 11, INK, 17);
    cur.y -= 8;
  }

  drawParagraph(pdf, cur, doc.taxDisclaimer, sans, 10, MUTED, 15);
  cur.y -= 4;
  drawParagraph(pdf, cur, doc.supportLine, sans, 10, MUTED, 15);

  if (doc.platformNote) {
    cur.y -= 4;
    drawParagraph(pdf, cur, doc.platformNote, sans, 9, FAINT, 14);
  }

  cur.y -= 10;
  drawParagraph(pdf, cur, doc.pdfFooter, sans, 9, FAINT, 13);

  return await pdf.save({ useObjectStreams: false });
}
