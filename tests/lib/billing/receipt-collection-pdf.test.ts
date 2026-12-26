import fontkit from "@pdf-lib/fontkit";
import { PDFDocument } from "pdf-lib";
import { afterEach, expect, it, vi } from "vitest";
import { buildReceiptDocument } from "@/lib/billing/receipt-document";
import { loadReceiptFontBytes, UnsupportedReceiptCharacterError } from "@/lib/billing/receipt-fonts";
import { renderReceiptCollectionPdf, renderReceiptPdf } from "@/lib/billing/receipt-pdf";
import { extractPdfText } from "./helpers/pdf-text";

function receipts(studioName: string) {
  const card = buildReceiptDocument({
    studioName, studioContactEmail: null, clientName: "Cafe\u0301", documentClientName: "Δανάη\u00a0Иванова",
    reasonLabel: "Treatment", amountCents: 12345, currencyCode: "cad",
    paidAt: new Date("2026-03-04T15:09:00Z"), livemode: true,
    settlement: { kind: "card", last4: "4242", stripePaymentIntentId: "pi_test", stripeChargeId: null },
  });
  const recorded = {
    ...card,
    pdfHeading: "Studio-recorded payment receipt",
    lead: `${studioName} recorded receiving $50.00 CAD outside Hone.`,
    detailRows: [
      { label: "Amount recorded", value: "$50.00 CAD", monospace: false },
      { label: "Payment method", value: "Cash", monospace: false },
      { label: "Tax", value: "$5.00 CAD", monospace: false },
      { label: "Refunds recorded", value: "$10.00 CAD", monospace: false },
      { label: "Custom", value: "Å".repeat(160), monospace: true },
    ],
  };
  return [card, recorded, card];
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("matches uncached bytes for concurrent collections with different studios and glyph orders", async () => {
  vi.setSystemTime(new Date("2026-04-01T10:00:00Z"));
  const first = receipts("Étoile");
  const second = receipts("Αθήνα").slice(1);
  const register = PDFDocument.prototype.registerFontkit;
  const reference = vi.spyOn(PDFDocument.prototype, "registerFontkit").mockImplementation(function (this: PDFDocument) {
    register.call(this, fontkit);
  });
  const expectedFirst = await renderReceiptCollectionPdf(first);
  const expectedSecond = await renderReceiptCollectionPdf(second);
  reference.mockRestore();

  const [a, b] = await Promise.all([renderReceiptCollectionPdf(first), renderReceiptCollectionPdf(second)]);
  expect(Buffer.from(a).equals(expectedFirst)).toBe(true);
  expect(Buffer.from(b).equals(expectedSecond)).toBe(true);
  const text = await extractPdfText(a);
  expect(text).toContain("Étoile");
  expect(text).not.toContain("Αθήνα");
  expect(text).toContain("$123.45 CAD");
  expect(text).toContain("$10.00 CAD");
});

it("reuses only default label runs on the same collection face", async () => {
  const register = vi.spyOn(PDFDocument.prototype, "registerFontkit");
  const docs = receipts("Example");
  await renderReceiptPdf(docs[0]);
  await renderReceiptCollectionPdf([docs[0]]);
  await renderReceiptCollectionPdf(docs);
  const [[single], [one], [collection]] = register.mock.calls;
  expect(single).toBe(fontkit);
  expect(one).toBe(fontkit);

  const bold = collection.create(loadReceiptFontBytes("sansBold"));
  const label = bold.layout("Amount:");
  expect(bold.layout("Amount:") === label).toBe(true);
  const features = { kern: false, unknownFeature: true };
  expect(bold.layout("Amount:", features) === label).toBe(false);
  expect(bold.layout("Amount:", []) === label).toBe(false);
  expect(collection.create(loadReceiptFontBytes("sansBold")).layout("Amount:") === label).toBe(false);
  const regular = collection.create(loadReceiptFontBytes("sans"));
  const footer = regular.layout("Powered by Hone");
  expect(regular.layout("Powered by Hone") === footer).toBe(true);
  expect(regular.layout("Amount:") === regular.layout("Amount:")).toBe(false);
  for (const text of ["Custom:", "Amount: ", "Étoile", "$123.45 CAD", "Card ending in 4242", docs[0].lead]) {
    expect(bold.layout(text) === bold.layout(text)).toBe(false);
    expect(regular.layout(text) === regular.layout(text)).toBe(false);
  }
});

it.each(["漢", "\ud800"])("refuses an unsupported character in the last receipt", async (greeting) => {
  const docs = receipts("Example");
  await expect(renderReceiptCollectionPdf([...docs, { ...docs[0], greeting }]))
    .rejects.toBeInstanceOf(UnsupportedReceiptCharacterError);
});
