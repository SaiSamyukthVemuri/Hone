import { describe, expect, it } from "vitest";
import { inflateSync } from "node:zlib";
import {
  buildReceiptDocument,
  type ReceiptFacts,
} from "@/lib/billing/receipt-document";
import {
  renderReceiptPdf,
  splitOversizedToken,
  graphemes,
  wrapReceiptText,
  NON_BREAKING_SPACES,
} from "@/lib/billing/receipt-pdf";
import {
  UnsupportedReceiptCharacterError,
  findUnsupportedCharacters,
  receiptFontPath,
  RECEIPT_FONT_FILES,
} from "@/lib/billing/receipt-fonts";
import {
  extractPdfText,
  pdfMappedCodePoints,
  pdfPageCount,
  pdfTextRuns,
} from "./helpers/pdf-text";
import { buildPaymentReceiptEmail } from "@/lib/email/templates/payment-receipt";

const CARD: ReceiptFacts = {
  studioName: "Willow Physiotherapy",
  studioContactEmail: "hello@willowphysio.test",
  clientName: "Dana Reed",
  reasonLabel: "Session payment",
  amountCents: 12500,
  currencyCode: "cad",
  paidAt: new Date("2026-03-04T15:09:00Z"),
  livemode: true,
  settlement: {
    kind: "card",
    last4: "4242",
    stripePaymentIntentId: "pi_live_1",
    stripeChargeId: "ch_live_1",
  },
};

describe("the PDF is a real, single-page, readable document", () => {
  it("starts with a PDF header and ends with the trailer", async () => {
    const bytes = await renderReceiptPdf(buildReceiptDocument(CARD));
    const buf = Buffer.from(bytes);
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(buf.toString("latin1")).toContain("%%EOF");
    expect(bytes.byteLength).toBeGreaterThan(1000);
  });

  it("is exactly one page", async () => {
    expect(await pdfPageCount(await renderReceiptPdf(buildReceiptDocument(CARD)))).toBe(1);
  });

  it("CARRIES ACTUAL TEXT — not an empty page with rules on it", async () => {
    const text = await extractPdfText(await renderReceiptPdf(buildReceiptDocument(CARD)));
    expect(text.length).toBeGreaterThan(300);
    expect(text).toContain("Hone");
    expect(text).toContain("Receipt");
  });
});

describe("the PDF and the email say the SAME things", () => {
  it("every money-bearing fact appears in the PDF bytes", async () => {
    const text = await extractPdfText(await renderReceiptPdf(buildReceiptDocument(CARD)));
    expect(text).toContain("$125.00 CAD");
    expect(text).toContain("2026-03-04 15:09 UTC");
    expect(text).toContain("Card ending in 4242");
    expect(text).toContain("Session payment");
    expect(text).toContain("Willow Physiotherapy");
  });

  it("the amount and date in the PDF are byte-for-byte the email's", async () => {
    const email = buildPaymentReceiptEmail({
      studioName: CARD.studioName, studioContactEmail: CARD.studioContactEmail,
      clientName: CARD.clientName, chargeReasonLabel: CARD.reasonLabel,
      amountCents: CARD.amountCents, currencyCode: CARD.currencyCode,
      chargedAt: CARD.paidAt, stripePaymentIntentId: "pi_live_1",
      stripeChargeId: "ch_live_1", last4: "4242", livemode: true,
    });
    const pdfText = await extractPdfText(await renderReceiptPdf(buildReceiptDocument(CARD)));
    const amount = /\$\d+\.\d\d CAD/.exec(email.text)?.[0];
    const date = /\d{4}-\d\d-\d\d \d\d:\d\d UTC/.exec(email.text)?.[0];
    expect(amount).toBeTruthy();
    expect(date).toBeTruthy();
    expect(pdfText).toContain(amount!);
    expect(pdfText).toContain(date!);
  });

  it("carries the approved live copy verbatim, including the platform note", async () => {
    const text = await extractPdfText(await renderReceiptPdf(buildReceiptDocument(CARD)));
    expect(text).toContain("This receipt confirms that a card payment was processed by");
    expect(text).toContain("not a tax invoice unless");
    expect(text).toContain("not the treatment provider or merchant of record");
  });

  it("the live PDF shows NO Stripe ids, exactly like the live email", async () => {
    const text = await extractPdfText(await renderReceiptPdf(buildReceiptDocument(CARD)));
    expect(text).not.toContain("pi_live_1");
    expect(text).not.toContain("ch_live_1");
  });

  it("the TEST-mode PDF does show them, so the assertion above is not vacuous", async () => {
    const text = await extractPdfText(
      await renderReceiptPdf(buildReceiptDocument({ ...CARD, livemode: false })),
    );
    expect(text).toContain("pi_live_1");
    expect(text).toContain("ch_live_1");
  });

  it("writes no copy of its own", async () => {
    const doc = buildReceiptDocument(CARD);
    const text = await extractPdfText(await renderReceiptPdf(doc));
    const allowed = [
      doc.studioDisplayName, doc.pdfHeading, doc.pdfFooter,
      doc.greeting, doc.lead, doc.taxDisclaimer,
      doc.supportLine, doc.platformNote ?? "",
      doc.contact?.line ?? "",
      ...doc.detailRows.flatMap((r) => [`${r.label}:`, r.value]),
    ].join(" ");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      expect(allowed).toContain(trimmed);
    }
  });
});

describe("the same receipt renders the same bytes", () => {
  it("is deterministic across calls", async () => {
    const a = await renderReceiptPdf(buildReceiptDocument(CARD));
    const b = await renderReceiptPdf(buildReceiptDocument(CARD));
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it("the metadata dates are PINNED TO THE PAYMENT, not to the clock", async () => {
    const buf = Buffer.from(await renderReceiptPdf(buildReceiptDocument(CARD)));
    const latin = buf.toString("latin1");
    expect(latin).toContain("CreationDate (D:20260304150900Z)");
    expect(latin).toContain("ModDate (D:20260304150900Z)");

    const other = Buffer.from(
      await renderReceiptPdf(
        buildReceiptDocument({ ...CARD, paidAt: new Date("2025-11-20T08:01:02Z") }),
      ),
    ).toString("latin1");
    expect(other).toContain("CreationDate (D:20251120080102Z)");
  });

  it("ANTI-VACUITY: a different receipt renders different bytes", async () => {
    const a = await renderReceiptPdf(buildReceiptDocument(CARD));
    const b = await renderReceiptPdf(
      buildReceiptDocument({ ...CARD, amountCents: 12501 }),
    );
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });

  it("the filename is deterministic and carries no client identity", () => {
    const doc = buildReceiptDocument(CARD);
    expect(doc.pdfFileName).toBe("receipt-2026-03-04.pdf");
    expect(doc.pdfFileName.toLowerCase()).not.toContain("dana");
  });
});

describe("names render faithfully, or the receipt is not produced", () => {
  const withNames = (studioName: string, clientName: string): ReceiptFacts => ({
    ...CARD,
    studioName,
    clientName,
  });

  const SUPPORTED: Array<[string, string, string]> = [
    ["latin-1 accents", "Café Beauté", "Zoë Ångström"],
    ["latin extended-A", "Kraków Fizjoterapia", "Łukasz Wiśniewski"],
    ["latin extended (Icelandic)", "Þórshöfn Sjúkraþjálfun", "Þóra Ólafsdóttir"],
    ["turkish dotted/dotless i", "İstanbul Fizyoterapi", "Gülşah Çağlar"],
    ["greek", "Ωμέγα Φυσιοθεραπεία", "Γιώργος Παπαδόπουλος"],
    ["cyrillic", "Омега Физиотерапия", "Дарья Ковалёва"],
    ["typographic punctuation", "O’Neill — Physio", "Zoë O’Neill"],
  ];

  it.each(SUPPORTED)("%s survives into the PDF verbatim", async (_label, studio, client) => {
    const text = await extractPdfText(
      await renderReceiptPdf(buildReceiptDocument(withNames(studio, client))),
    );
    expect(text).toContain(studio);
    expect(text).toContain(client);
    const control = await extractPdfText(
      await renderReceiptPdf(buildReceiptDocument(withNames("Willow", "Dana"))),
    );
    const marks = (t: string) => (t.match(/\?/g) ?? []).length;
    expect(marks(text)).toBe(marks(control));
  });

  it("COMBINING marks render as the composed name, not as missing glyphs", async () => {
    const decomposed = "Zoë Café";
    const text = await extractPdfText(
      await renderReceiptPdf(buildReceiptDocument(withNames("Café Beauté", decomposed))),
    );
    expect(text.normalize("NFC")).toContain(decomposed.normalize("NFC"));
    const control = await extractPdfText(
      await renderReceiptPdf(buildReceiptDocument(withNames("Willow", "Dana"))),
    );
    expect((text.match(/\?/g) ?? []).length).toBe((control.match(/\?/g) ?? []).length);
  });

  it("REFUSES rather than corrupts when a character is outside coverage", async () => {
    for (const name of ["東京スタジオ", "Dana 🎉", "नमस्ते क्लिनिक"]) {
      await expect(
        renderReceiptPdf(buildReceiptDocument(withNames(name, "Dana"))),
      ).rejects.toBeInstanceOf(UnsupportedReceiptCharacterError);
    }
  });

  it("the refusal names the offending characters and claims no email was sent", async () => {
    let err: unknown;
    try {
      await renderReceiptPdf(buildReceiptDocument(withNames("東京", "Dana")));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(UnsupportedReceiptCharacterError);
    const typed = err as UnsupportedReceiptCharacterError;
    expect(typed.characters).toEqual(["東", "京"]);
    expect(typed.message).toContain("U+6771");
    expect(typed.message).toContain("no email was sent");
  });

  it("ANTI-VACUITY: coverage detection distinguishes supported from not", () => {
    expect(findUnsupportedCharacters("Café Beauté — Ωμέγα Дарья", "sans")).toEqual([]);
    expect(findUnsupportedCharacters("東京", "sans")).toEqual(["東", "京"]);
    expect(findUnsupportedCharacters("東 東 京", "sans")).toEqual(["東", "京"]);
  });

  it("nothing in the renderer rewrites text any more", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(process.cwd(), "lib/billing/receipt-pdf.ts"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
    expect(code).not.toContain("toWinAnsiSafe");
    expect(code).not.toContain('"?"');
    expect(code).not.toMatch(/\.normalize\(/);
    expect(code).not.toContain("StandardFonts");
  });
});

describe("long unbroken text wraps instead of running off the page", () => {
  const PAGE_WIDTH = 612;
  const MARGIN = 56;

  const LONG: Array<[string, Partial<ReceiptFacts>]> = [
    [
      "long contact address",
      {
        studioContactEmail:
          "reception.appointments.billing.and.accounts.department@willow-physiotherapy-and-rehabilitation-centre-of-greater-toronto.example",
      },
    ],
    [
      "unspaced studio name",
      { studioName: "WillowPhysiotherapyAndRehabilitationCentreOfGreaterTorontoIncorporated" },
    ],
    [
      "unspaced client name",
      { clientName: "Bartholomew-Fitzgerald-Montgomery-Wellington-Highwater-Carrington" },
    ],
    [
      "long stripe ids in the monospace column",
      {
        livemode: false,
        settlement: {
          kind: "card" as const,
          last4: "4242",
          stripePaymentIntentId: `pi_test_${"A1b2C3d4E5f6".repeat(6)}`,
          stripeChargeId: `ch_test_${"Z9y8X7w6V5u4".repeat(6)}`,
        },
      },
    ],
  ];

  it.each(LONG)("%s: every drawn run stays inside the margins", async (_label, over) => {
    const bytes = await renderReceiptPdf(buildReceiptDocument({ ...CARD, ...over }));
    const runs = await pdfTextRuns(bytes);
    expect(runs.length).toBeGreaterThan(5);
    for (const run of runs) {
      expect(run.x).toBeGreaterThanOrEqual(MARGIN - 1);
      expect(run.x + run.width).toBeLessThanOrEqual(PAGE_WIDTH - MARGIN + 1);
    }
  });

  it.each(LONG)("%s: no text is LOST — every character survives", async (_label, over) => {
    const facts = { ...CARD, ...over } as ReceiptFacts;
    const doc = buildReceiptDocument(facts);
    const text = await extractPdfText(await renderReceiptPdf(doc));
    const flat = text.replace(/\s+/g, "");
    for (const row of doc.detailRows) {
      expect(flat).toContain(row.value.replace(/\s+/g, ""));
    }
    if (doc.contact) {
      expect(flat).toContain(doc.contact.email.replace(/\s+/g, ""));
    }
  });

  it("CLUSTERS by grapheme — a combining mark is never a unit of its own", () => {
    expect(graphemes("Ae\u0301")).toEqual(["A", "e\u0301"]);
    expect(graphemes("o\u0308o\u0308")).toEqual(["o\u0308", "o\u0308"]);
    expect(graphemes("a\u0301\u0308")).toEqual(["a\u0301\u0308"]);
    expect(graphemes("A\u{1D400}")).toEqual(["A", "\u{1D400}"]);
    expect(graphemes("abc")).toEqual(["a", "b", "c"]);
  });

  it("splits by GRAPHEME, so a combining mark is never orphaned", async () => {
    const { PDFDocument } = await import("pdf-lib");
    const fontkitMod = (await import("@pdf-lib/fontkit")).default;
    const { loadReceiptFontBytes } = await import("@/lib/billing/receipt-fonts");
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkitMod);
    const font = await pdf.embedFont(loadReceiptFontBytes("sans"), { subset: true });

    const token = "Ae\u0301o\u0308".repeat(40);
    expect(token).toContain("\u0301");

    const chunks = splitOversizedToken(token, font, 11, 340);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(/^[\u0300-\u036F]/.test(chunk)).toBe(false);
      expect(font.widthOfTextAtSize(chunk, 11)).toBeLessThanOrEqual(340);
    }
    expect(chunks.join("")).toBe(token);
  });

  it("splitting never halves a surrogate pair", async () => {
    const { PDFDocument } = await import("pdf-lib");
    const fontkitMod = (await import("@pdf-lib/fontkit")).default;
    const { loadReceiptFontBytes } = await import("@/lib/billing/receipt-fonts");
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkitMod);
    const font = await pdf.embedFont(loadReceiptFontBytes("sans"), { subset: true });
    const token = "A\u{1D400}".repeat(40);
    for (const chunk of splitOversizedToken(token, font, 11, 340)) {
      expect(/[\uD800-\uDBFF]$/.test(chunk)).toBe(false);
      expect(/^[\uDC00-\uDFFF]/.test(chunk)).toBe(false);
    }
  });

  it("does not shrink important text away to make it fit", async () => {
    const bytes = await renderReceiptPdf(
      buildReceiptDocument({
        ...CARD,
        studioName: "WillowPhysiotherapyAndRehabilitationCentreOfGreaterTorontoIncorporated",
      }),
    );
    expect(await extractPdfText(bytes)).toContain("$125.00 CAD");
  });

  it("stays within one page for every long case", async () => {
    for (const [, over] of LONG) {
      expect(await pdfPageCount(await renderReceiptPdf(buildReceiptDocument({ ...CARD, ...over })))).toBe(1);
    }
  });
});

describe("the fonts are bundled, licensed, and reach the deployment", () => {
  it("all four faces exist on disk and are real TrueType files", async () => {
    const { readFileSync, statSync } = await import("node:fs");
    for (const role of ["sans", "sansBold", "mono", "serifBold"] as const) {
      const p = receiptFontPath(role);
      expect(statSync(p).size).toBeGreaterThan(100_000);
      const head = readFileSync(p).subarray(0, 4);
      expect(
        head.equals(Buffer.from([0, 1, 0, 0])) ||
          head.toString("latin1") === "true" ||
          head.toString("latin1") === "ttcf",
      ).toBe(true);
    }
  });

  it("the licence ships beside them", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const licence = readFileSync(join(process.cwd(), "lib/billing/fonts/LICENSE.txt"), "utf8");
    expect(licence).toContain("Bitstream Vera");
    expect(licence).toContain("Permission is hereby granted");
  });

  it("next.config FORCE-INCLUDES the fonts in the serverless trace", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const cfg = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
    expect(cfg).toContain("outputFileTracingIncludes");
    expect(cfg).toContain("./lib/billing/fonts/**");
  });

  it("no font is fetched at runtime and no external renderer is used", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    for (const f of ["lib/billing/receipt-pdf.ts", "lib/billing/receipt-fonts.ts"]) {
      const code = readFileSync(join(process.cwd(), f), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^[ \t]*\/\/.*$/gm, "");
      expect(code).not.toMatch(/\bfetch\(/);
      expect(code).not.toMatch(/https?:\/\//);
      expect(code).not.toMatch(/puppeteer|playwright|chromium/i);
    }
  });

  it("the file map covers exactly the four roles the renderer uses", () => {
    expect(Object.keys(RECEIPT_FONT_FILES).sort()).toEqual([
      "mono",
      "sans",
      "sansBold",
      "serifBold",
    ]);
  });

  it("SUBSETTING keeps the attachment small despite 2.1MB of bundled faces", async () => {
    const ascii = await renderReceiptPdf(buildReceiptDocument(CARD));
    const greek = await renderReceiptPdf(
      buildReceiptDocument({ ...CARD, studioName: "Ωμέγα Φυσιοθεραπεία", clientName: "Дарья" }),
    );
    expect(ascii.byteLength).toBeLessThan(200_000);
    expect(greek.byteLength).toBeLessThan(200_000);
    expect(ascii.byteLength).toBeLessThan(2_100_000 / 4);
  });
});

describe("whitespace in a name is reproduced, not normalised", () => {
  const facts = (studioName: string): ReceiptFacts => ({ ...CARD, studioName });

  async function font() {
    const { PDFDocument } = await import("pdf-lib");
    const fontkitMod = (await import("@pdf-lib/fontkit")).default;
    const { loadReceiptFontBytes } = await import("@/lib/billing/receipt-fonts");
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkitMod);
    return await pdf.embedFont(loadReceiptFontBytes("sans"), { subset: true });
  }

  const SPACING: Array<[string, string, number]> = [
    ["non-breaking space U+00A0", "Café\u00A0Beauté", 0x00a0],
    ["narrow no-break space U+202F", "Café\u202FBeauté", 0x202f],
    ["figure space U+2007", "Suite\u20072B Physio", 0x2007],
  ];

  it.each(SPACING)("%s reaches the PDF as itself", async (_label, name, cp) => {
    const bytes = await renderReceiptPdf(buildReceiptDocument(facts(name)));
    expect(pdfMappedCodePoints(bytes).has(cp)).toBe(true);
  });

  it("ANTI-VACUITY: an ordinary space does NOT produce those code points", async () => {
    const bytes = await renderReceiptPdf(buildReceiptDocument(facts("Café Beauté")));
    const mapped = pdfMappedCodePoints(bytes);
    for (const [, , cp] of SPACING) expect(mapped.has(cp)).toBe(false);
    expect(mapped.has(0x00e9)).toBe(true);
  });

  it("the wrapper preserves whitespace runs byte for byte", async () => {
    const f = await font();
    for (const text of [
      "one  two three   four",
      "Café\u00A0Beauté",
      "Café\u202FBeauté",
      "a\u2009b",
    ]) {
      expect(wrapReceiptText(text, f, 11, 10_000)).toEqual([text]);
    }
  });

  it.each(NON_BREAKING_SPACES.map((c) => [`U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`, c] as const))(
    "%s is never used as a break opportunity",
    async (_label, ch) => {
      const f = await font();
      const glued = `Alpha${ch}Beta`;
      const width = f.widthOfTextAtSize(`${glued} Gam`, 11);
      expect(wrapReceiptText(`${glued} Gamma`, f, 11, width)).toEqual([glued, "Gamma"]);
    },
  );

  it("the non-breaking list is PINNED INDEPENDENTLY of itself", () => {
    expect([...NON_BREAKING_SPACES].sort()).toEqual(
      ["\u00A0", "\u2007", "\u202F", "\u2060", "\uFEFF"].sort(),
    );
  });

  it("ANTI-VACUITY: an ordinary space in the same position DOES wrap", async () => {
    const f = await font();
    const width = f.widthOfTextAtSize("Alpha Beta Gam", 11);
    expect(wrapReceiptText("Alpha Beta Gamma", f, 11, width).length).toBeGreaterThan(1);
  });

  it("BREAKABLE Unicode spaces still break — the exclusion is not blanket", async () => {
    const f = await font();
    for (const ch of ["\u2009", "\u2003", "\u2002"]) {
      const width = f.widthOfTextAtSize("Alpha Bet", 11);
      const lines = wrapReceiptText(`Alpha${ch}Beta Gamma`, f, 11, width);
      expect(lines.length).toBeGreaterThan(1);
      expect(lines[0]).toBe("Alpha");
    }
  });

  it("the non-breaking list and the break set cannot disagree", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(process.cwd(), "lib/billing/receipt-pdf.ts"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
    expect(code).toContain("NON_BREAKING_SPACES.map");
    expect(code).not.toMatch(/\\u2000-\\u200A/);
  });

  it("a glued pair too wide for its column hard-splits rather than clipping", async () => {
    const f = await font();
    for (const ch of NON_BREAKING_SPACES) {
      const glued = `Alpha${ch}Beta`;
      const tooNarrow = f.widthOfTextAtSize("Alpha", 11) * 1.1;
      const forced = wrapReceiptText(glued, f, 11, tooNarrow);
      expect(forced).not.toEqual(["Alpha", "Beta"]);
      expect(forced.join("")).toBe(glued);
      for (const l of forced) {
        expect(f.widthOfTextAtSize(l, 11)).toBeLessThanOrEqual(tooNarrow);
      }
    }
  });

  it("a break consumes only the whitespace it breaks at", async () => {
    const f = await font();
    const text = "one  two three   four";
    const narrow = wrapReceiptText(text, f, 11, f.widthOfTextAtSize("one  two", 11));
    expect(narrow.join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
    expect(narrow[0]).toBe("one  two");
  });

  it("ANTI-VACUITY: the previous implementation would fail all of this", () => {
    expect("Café\u00A0Beauté".split(/\s+/).join(" ")).toBe("Café Beauté");
    expect("one  two".split(/\s+/).join(" ")).toBe("one two");
  });
});
