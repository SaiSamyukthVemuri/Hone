import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { LIVE_PLATFORM_NOTE, type ReceiptDocument } from "@/lib/billing/receipt-document";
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

export function graphemes(text: string): string[] {
  const Seg = (
    Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string }> } }
  ).Segmenter;
  if (Seg) {
    return [...new Seg("en", { granularity: "grapheme" }).segment(text)].map((s) => s.segment);
  }
  return [...text];
}

type WidthMeasurer = Pick<PDFFont, "widthOfTextAtSize">;

export function splitOversizedToken(
  token: string,
  font: WidthMeasurer,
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

export function wrapReceiptText(text: string, font: WidthMeasurer, size: number, maxWidth: number): string[] {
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

function cacheReceiptWrapping(): typeof wrapReceiptText {
  const cachedLines = new Map<WidthMeasurer, Map<string, string[]>>();
  return (text, font, size, width) => {
    let byText = cachedLines.get(font);
    if (!byText) {
      byText = new Map();
      cachedLines.set(font, byText);
    }
    const key = `${size}:${width}:${text}`;
    const cached = byText.get(key);
    if (cached) return cached;
    const lines = wrapReceiptText(text, font, size, width);
    if (byText.size < 2_000) byText.set(key, lines);
    return lines;
  };
}

type PdfFontkit = Parameters<PDFDocument["registerFontkit"]>[0];

const COLLECTION_LABELS = new Map<string, readonly string[]>([
  ["DejaVuSans-Bold", [
    "Payment Receipt", "Payment receipt", "Fee waiver confirmation",
    "Receipt number:", "Business:", "Service:", "Appointment date:",
    "Studio:", "Client:", "Amount:", "Reason:", "Date:", "Payment method:",
    "Original card payment:", "Confirmed refunds:", "Net payment:", "Refund status:",
    "Visit total:", "Amount paid:", "Refunded:", "Tax refunded:", "Paid after refund:",
    "Original fee:", "Amount waived:", "Remaining balance:",
    "Subtotal:", "Tax:", "Tax registration:",
    "Original visit total:", "Visit subtotal:", "Visit tax:",
  ]],
  ["DejaVuSans", ["Powered by Hone", LIVE_PLATFORM_NOTE]],
]);

const collectionFontkit: PdfFontkit = {
  create(bytes, name) {
    const face = fontkit.create(bytes, name);
    const labels = face.postscriptName && COLLECTION_LABELS.get(face.postscriptName);
    if (!labels) return face;

    const layout = face.layout.bind(face);
    const runs = new Map<string, ReturnType<typeof layout>>();
    face.layout = (text, features) => {
      if (features !== undefined) return layout(text, features);
      // Security: retain only the literal, even when a private receipt value matches it.
      const label = labels.find((literal) => literal === text);
      if (!label) return layout(text);
      const cached = runs.get(label);
      if (cached) return cached;
      const run = layout(label);
      runs.set(label, run);
      return run;
    };
    return face;
  },
};

async function embedReceiptFonts(pdf: PDFDocument, kit: PdfFontkit = fontkit) {
  pdf.registerFontkit(kit);
  const embed = (role: ReceiptFontRole) => pdf.embedFont(loadReceiptFontBytes(role), { subset: true });
  const sans = await embed("sans");
  const sansBold = await embed("sansBold");
  const serifBold = await embed("serifBold");
  const mono = await embed("mono");
  return { sans, sansBold, serifBold, mono };
}

// Constraint: invalid glyphs refuse the whole PDF, including any receipt collection.
function assertDocumentSupported(doc: ReceiptDocument): void {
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
}

function drawReceipt(
  pdf: PDFDocument,
  doc: ReceiptDocument,
  { sans, sansBold, serifBold, mono }: Awaited<ReturnType<typeof embedReceiptFonts>>,
  wrap = wrapReceiptText,
): void {
  const cur: Cursor = {
    page: pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]),
    y: PAGE_HEIGHT - MARGIN,
  };

  const paragraph = (text: string, font: PDFFont, size: number, color: ReturnType<typeof rgb>, leading: number) => {
    for (const line of wrap(text, font, size, CONTENT_WIDTH)) {
      ensureRoom(pdf, cur, leading);
      cur.page.drawText(line, { x: MARGIN, y: cur.y, size, font, color });
      cur.y -= leading;
    }
  };

  paragraph(doc.studioDisplayName, serifBold, 24, INK, 30);
  cur.y -= 6;

  paragraph(doc.pdfHeading, sansBold, 13, MUTED, 20);
  cur.y -= 14;

  paragraph(doc.greeting, sans, 12, INK, 20);
  cur.y -= 4;
  paragraph(doc.lead, sans, 11, MUTED, 17);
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
    const valueLines = wrap(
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
    paragraph(doc.contact.line, sans, 11, INK, 17);
    cur.y -= 8;
  }

  paragraph(doc.taxDisclaimer, sans, 10, MUTED, 15);
  cur.y -= 4;
  paragraph(doc.supportLine, sans, 10, MUTED, 15);

  if (doc.platformNote) {
    cur.y -= 4;
    paragraph(doc.platformNote, sans, 9, FAINT, 14);
  }

  cur.y -= 10;
  paragraph(doc.pdfFooter, sans, 9, FAINT, 13);
}

export async function renderReceiptPdf(doc: ReceiptDocument): Promise<Uint8Array> {
  assertDocumentSupported(doc);
  const pdf = await PDFDocument.create();
  const fonts = await embedReceiptFonts(pdf);
  pdf.setTitle(doc.pdfTitle);
  pdf.setSubject(doc.subject);
  pdf.setProducer("Hone");
  pdf.setCreator("Hone");
  pdf.setCreationDate(doc.issuedAt);
  pdf.setModificationDate(doc.issuedAt);

  drawReceipt(pdf, doc, fonts);
  return pdf.save({ useObjectStreams: false });
}

export async function renderReceiptCollectionPdf(receipts: readonly ReceiptDocument[], title = "Selected payment receipts"): Promise<Uint8Array> {
  for (const receipt of receipts) assertDocumentSupported(receipt);
  const collection = await PDFDocument.create();
  collection.setTitle(title);
  collection.setProducer("Hone");
  const fonts = await embedReceiptFonts(collection, receipts.length > 1 ? collectionFontkit : fontkit);
  const wrap = cacheReceiptWrapping();
  for (const receipt of receipts) drawReceipt(collection, receipt, fonts, wrap);
  return collection.save();
}
