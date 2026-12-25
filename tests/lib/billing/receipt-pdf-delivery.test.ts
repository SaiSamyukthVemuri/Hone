import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractPdfText } from "./helpers/pdf-text";

// ===========================================================================
// PAY-RECEIPT-PDF — ONE email, ONE attachment, or nothing at all
// ===========================================================================
//
// The product requirement is that an automatic receipt is not release-complete
// without an attached Hone-generated PDF. That turns "the PDF failed" into a
// DELIVERY question, not a cosmetic one: sending the email anyway would ship a
// receipt the product does not consider a receipt.
//
// The statement-level mock is reused verbatim from
// payment-receipt-outcome-persistence.test.ts, because the thing that must be
// proven here is the same thing it proves: which UPDATE ran, in what order,
// and what the row was left as. A PDF failure that strands the row at
// 'sending' would hide the manual Send button and make the receipt
// permanently unretryable -- the exact defect that suite exists for.
// ===========================================================================

type Stmt = {
  key: string;
  table: string;
  op: "select" | "update";
  payload?: Record<string, unknown>;
  filters: Array<[string, unknown]>;
};

const h = vi.hoisted(() => ({
  livemode: true,
  // key -> { data, error }
  responses: {} as Record<string, { data: unknown; error: unknown }>,
  stmts: [] as Array<{
    key: string;
    table: string;
    op: string;
    payload?: Record<string, unknown>;
    filters: Array<[string, unknown]>;
  }>,
  alerts: [] as Array<Record<string, unknown>>,
  sends: [] as Array<Record<string, unknown>>,
  sendResult: { ok: true } as Record<string, unknown>,
}));

vi.mock("@/lib/stripe/server", () => ({
  inferStripeLivemode: () => h.livemode,
}));

vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: async (a: Record<string, unknown>) => {
    h.alerts.push(a);
  },
}));

vi.mock("@/lib/email/send-appointment", () => ({
  sendEmailSafely: async (opts: Record<string, unknown>) => {
    h.sends.push(opts);
    return h.sendResult;
  },
}));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (name: string, params: Record<string, unknown>) => {
      h.stmts.push({ key: `rpc:${name}`, table: name, op: "rpc", payload: params, filters: [] });
      return h.responses[`rpc:${name}`] ?? { data: null, error: null };
    },
    from(table: string) {
      const st: Stmt = { key: "", table, op: "select", filters: [] };
      const q: Record<string, unknown> = {};
      const settle = () => {
        // Statement identity:
        //   update -> the receipt_status it is trying to write
        //   select -> the table (the two attempt selects are told apart by
        //             the narrow re-read column list)
        if (st.op === "update") {
          st.key = `${table}:update:${String(st.payload?.receipt_status)}`;
        } else {
          st.key = `${table}:select`;
        }
        h.stmts.push({ ...st });
        return (
          h.responses[st.key] ?? { data: st.op === "update" ? [] : null, error: null }
        );
      };
      q.select = (cols?: string) => {
        if (st.op === "select" && typeof cols === "string" && cols.startsWith("receipt_status,")) {
          st.key = "reread";
        }
        if (st.op === "select" && st.key === "reread") {
          // keep the marker; settle() will use it
          const inner = { ...q };
          inner.maybeSingle = async () => {
            h.stmts.push({ ...st, key: "payment_charge_attempts:reread" });
            return (
              h.responses["payment_charge_attempts:reread"] ?? { data: null, error: null }
            );
          };
          return inner;
        }
        return q;
      };
      q.update = (payload: Record<string, unknown>) => {
        st.op = "update";
        st.payload = payload;
        return q;
      };
      q.eq = (col: string, val: unknown) => {
        st.filters.push([col, val]);
        return q;
      };
      q.or = (expr: string) => {
        st.filters.push(["__or__", expr]);
        return q;
      };
      q.is = () => q;
      q.order = () => q;
      q.maybeSingle = async () => {
        // The re-read marker set by select() must survive a chained .eq(),
        // which returns the ORIGINAL builder. Without this the re-read falls
        // through to the generic attempt select and every claim-loss case
        // reads as in_flight.
        if (st.op === "select" && st.key === "reread") {
          h.stmts.push({ ...st, key: "payment_charge_attempts:reread" });
          return (
            h.responses["payment_charge_attempts:reread"] ?? { data: null, error: null }
          );
        }
        return settle();
      };
      q.then = (resolve: (v: unknown) => unknown) => resolve(settle());
      return q;
    },
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.maybeSingle = async () => h.responses[`signed-in:${table}`] ?? { data: null, error: { code: "42501" } };
      return q;
    },
  }),
}));

import { sendPaymentChargeReceipt } from "@/lib/billing/payment-receipt";

const ATTEMPT = "att-1";
const STUDIO = "studio-1";
const CLIENT = "client-1";

function succeededAttempt(receiptStatus: string | null) {
  return {
    id: ATTEMPT,
    studio_id: STUDIO,
    client_id: CLIENT,
    charge_reason: "session_payment",
    amount_cents: 6000,
    currency: "cad",
    status: "succeeded",
    stripe_livemode: true,
    stripe_payment_intent_id: "pi_live_1",
    stripe_charge_id: "ch_live_1",
    charged_at: "2026-08-14T10:00:00.000Z",
    client_payment_method_id: "cpm-1",
    receipt_status: receiptStatus,
    receipt_sent_at: null,
    receipt_email_to: null,
  };
}

function baseline(receiptStatus: string | null = null) {
  h.livemode = true;
  h.stmts = [];
  h.alerts = [];
  h.sends = [];
  h.sendResult = { ok: true };
  h.responses = {
    "payment_charge_attempts:select": { data: succeededAttempt(receiptStatus), error: null },
    clients: { data: { id: CLIENT, studio_id: STUDIO, name: "A", email: "c@example.com" }, error: null },
    "clients:select": { data: { id: CLIENT, studio_id: STUDIO, name: "A", email: "c@example.com" }, error: null },
    "studios:select": { data: { id: STUDIO, name: "Willow", owner_email: "o@example.com", postcare_contact_email: null, timezone: "America/Toronto" }, error: null },
    "client_payment_methods:select": { data: { last4: "4242" }, error: null },
    // claim: one row updated
    "payment_charge_attempts:update:sending": { data: [{ id: ATTEMPT }], error: null },
    "payment_charge_attempts:update:sent": { data: [{ id: ATTEMPT }], error: null },
    "payment_charge_attempts:update:null": { data: [{ id: ATTEMPT }], error: null },
    "payment_charge_attempts:update:failed": { data: [{ id: ATTEMPT }], error: null },
  };
}

type Sent = {
  subject: string;
  html: string;
  text: string;
  attachments?: Array<{ filename: string; content: Buffer }>;
};

beforeEach(() => baseline());
afterEach(() => vi.restoreAllMocks());

describe("a successful receipt is ONE email carrying ONE PDF", () => {
  it("sends exactly one email with exactly one attachment", async () => {
    const res = await sendPaymentChargeReceipt({
      attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "prac-1",
    });
    expect(res.ok).toBe(true);
    expect(h.sends).toHaveLength(1);
    const sent = h.sends[0] as unknown as Sent;
    expect(sent.attachments).toHaveLength(1);
  });

  it("the attachment is a real PDF, named deterministically", async () => {
    await sendPaymentChargeReceipt({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p" });
    const att = (h.sends[0] as unknown as Sent).attachments![0]!;
    // charged_at is 2026-08-14 in the fixture.
    expect(att.filename).toBe("receipt-2026-08-14.pdf");
    expect(Buffer.isBuffer(att.content)).toBe(true);
    expect(att.content.subarray(0, 5).toString()).toBe("%PDF-");
    expect(att.content.toString("latin1")).toContain("%%EOF");
  });

  it("THE ATTACHED BYTES agree with the email body they arrive with", async () => {
    // The whole point of the canonical document. Asserted on the bytes that
    // were actually handed to the transport, not on a re-render.
    await sendPaymentChargeReceipt({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p" });
    const sent = h.sends[0] as unknown as Sent;
    const pdfText = await extractPdfText(sent.attachments![0]!.content);

    const amount = /\$\d+\.\d\d CAD/.exec(sent.text)?.[0];
    const date = /Date: (.*)/.exec(sent.text)?.[1];
    expect(amount).toBe("$60.00 CAD");
    expect(date).toBe("August 14, 2026 at 6:00 a.m.");
    expect(pdfText).toContain(amount!);
    expect(pdfText).toContain(date!);
    expect(pdfText).toContain("Card ending in 4242");
    // Live row: the approved live copy, and no Stripe ids.
    expect(pdfText).toContain("not the treatment provider or merchant of record");
    expect(pdfText).not.toContain("pi_live_1");
  });

  it("the row is still marked sent — payment truth is untouched", async () => {
    await sendPaymentChargeReceipt({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p" });
    const keys = h.stmts.map((s) => s.key);
    expect(keys).toContain("payment_charge_attempts:update:sending");
    expect(keys).toContain("payment_charge_attempts:update:sent");
  });
});

describe("a PDF failure sends NOTHING, and never strands the row", () => {
  it("submits no partial email, releases the claim, and says try again", async () => {
    vi.doMock("@/lib/billing/receipt-pdf", () => ({
      renderReceiptPdf: async () => {
        throw new Error("pdf engine exploded");
      },
      toWinAnsiSafe: (s: string) => s,
    }));
    vi.resetModules();
    const { sendPaymentChargeReceipt: fresh } = await import("@/lib/billing/payment-receipt");

    const res = await fresh({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p" });

    // NOTHING WAS SENT. Not a receipt without its attachment; nothing.
    expect(h.sends).toHaveLength(0);
    expect(res).toMatchObject({ ok: false, reason: "receipt_pdf_unavailable" });

    // The claim was RELEASED, so the manual Send button stays available.
    const keys = h.stmts.map((s) => s.key);
    expect(keys).toContain("payment_charge_attempts:update:sending");
    expect(keys).toContain("payment_charge_attempts:update:null");
    expect(keys).not.toContain("payment_charge_attempts:update:sent");

    // Visible to an operator, but only a warning: no money and no email are
    // at risk, so this must not read like the stranded-row emergencies.
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({
      severity: "warning",
      event: "payment_receipt_pdf_failed",
    });
    vi.doUnmock("@/lib/billing/receipt-pdf");
  });

  it("if the release ALSO fails, it escalates and still sends nothing", async () => {
    baseline();
    h.responses["payment_charge_attempts:update:null"] = {
      data: null,
      error: { code: "57014", message: "statement timeout" },
    };
    vi.doMock("@/lib/billing/receipt-pdf", () => ({
      renderReceiptPdf: async () => {
        throw new Error("pdf engine exploded");
      },
      toWinAnsiSafe: (s: string) => s,
    }));
    vi.resetModules();
    const { sendPaymentChargeReceipt: fresh } = await import("@/lib/billing/payment-receipt");

    const res = await fresh({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p" });

    expect(h.sends).toHaveLength(0);
    // Stuck at 'sending' and definitively nothing was dispatched, so the
    // operator instruction must NOT be "reconcile with the provider".
    expect(res).toMatchObject({ ok: false, reason: "send_failed_state_not_recorded" });
    const alert = h.alerts.at(-1) as Record<string, unknown>;
    expect(alert).toMatchObject({ severity: "critical" });
    expect(String(alert.message)).toContain("No client email went out");
    vi.doUnmock("@/lib/billing/receipt-pdf");
  });

  it("ANTI-VACUITY: with the real renderer the same fixture DOES send", async () => {
    // Without this, a harness that silently sent nothing would pass both tests
    // above while proving nothing about the failure path.
    baseline();
    vi.resetModules();
    const { sendPaymentChargeReceipt: fresh } = await import("@/lib/billing/payment-receipt");
    const res = await fresh({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p" });
    expect(res.ok).toBe(true);
    expect(h.sends).toHaveLength(1);
  });
});

describe("the automatic/manual claim protection is unchanged", () => {
  it("a row already sent is refused before any PDF work", async () => {
    baseline();
    h.responses["payment_charge_attempts:update:sending"] = { data: [], error: null };
    h.responses["payment_charge_attempts:reread"] = {
      data: { receipt_status: "sent", receipt_sent_at: "2026-08-14T10:05:00Z", receipt_email_to: "c@example.com" },
      error: null,
    };
    const res = await sendPaymentChargeReceipt({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p" });
    expect(res).toMatchObject({ ok: false, reason: "already_sent" });
    expect(h.sends).toHaveLength(0);
  });

  it("a send already in flight is refused before any PDF work", async () => {
    baseline();
    h.responses["payment_charge_attempts:update:sending"] = { data: [], error: null };
    h.responses["payment_charge_attempts:reread"] = {
      data: { receipt_status: "sending", receipt_sent_at: null, receipt_email_to: null },
      error: null,
    };
    const res = await sendPaymentChargeReceipt({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p" });
    expect(res).toMatchObject({ ok: false, reason: "in_flight" });
    expect(h.sends).toHaveLength(0);
  });
});

describe("an unsupported name fails preparation — zero emails, honest advice", () => {
  it("a name outside font coverage sends NOTHING and releases the claim", async () => {
    // The real path, end to end: no mocked renderer. A CJK studio name is a
    // declared coverage boundary, and the product rule is that a receipt is
    // never sent without its PDF -- so this must send zero emails rather than
    // a receipt that silently spells the studio "??".
    baseline();
    h.responses["studios:select"] = {
      data: { id: STUDIO, name: "東京スタジオ", owner_email: "o@example.com", postcare_contact_email: null },
      error: null,
    };
    const res = await sendPaymentChargeReceipt({
      attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p",
    });

    expect(h.sends).toHaveLength(0);
    expect(res).toMatchObject({ ok: false, reason: "receipt_pdf_unavailable" });

    // Claim released, so the row is not stranded and manual Send stays live.
    const keys = h.stmts.map((s) => s.key);
    expect(keys).toContain("payment_charge_attempts:update:null");
    expect(keys).not.toContain("payment_charge_attempts:update:sent");

    // "Try again" would be advice that can never succeed for this cause.
    expect(String((res as { message: string }).message)).not.toContain("Try sending the receipt again");
    expect(String((res as { message: string }).message)).toContain("cannot render");
  });

  it("a TRANSIENT failure still says try again — the two are told apart", async () => {
    // Anti-vacuity for the message above: the generic path must be unchanged.
    baseline();
    vi.doMock("@/lib/billing/receipt-pdf", () => ({
      renderReceiptPdf: async () => {
        throw new Error("transient render failure");
      },
    }));
    vi.resetModules();
    const { sendPaymentChargeReceipt: fresh } = await import("@/lib/billing/payment-receipt");
    const res = await fresh({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p" });
    expect(h.sends).toHaveLength(0);
    expect(String((res as { message: string }).message)).toContain("Try sending the receipt again");
    vi.doUnmock("@/lib/billing/receipt-pdf");
  });

  it("a SUPPORTED non-Latin name sends normally, with the name intact", async () => {
    // The boundary must be the font's, not a blanket refusal of non-ASCII.
    baseline();
    h.responses["studios:select"] = {
      data: { id: STUDIO, name: "Ωμέγα Φυσιοθεραπεία", owner_email: "o@example.com", postcare_contact_email: null },
      error: null,
    };
    h.responses["clients:select"] = {
      data: { id: CLIENT, studio_id: STUDIO, name: "Дарья Ковалёва", email: "c@example.com" },
      error: null,
    };
    const res = await sendPaymentChargeReceipt({
      attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p",
    });
    expect(res.ok).toBe(true);
    expect(h.sends).toHaveLength(1);
    const sent = h.sends[0] as unknown as Sent;
    const text = await extractPdfText(sent.attachments![0]!.content);
    expect(text).toContain("Ωμέγα Φυσιοθεραπεία");
    expect(text).toContain("Дарья Ковалёва");
  });

  it("the attachment stays small enough for any mail provider", async () => {
    baseline();
    await sendPaymentChargeReceipt({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p" });
    const att = (h.sends[0] as unknown as Sent).attachments![0]!;
    // Resend's limit is 40MB across all attachments; this is orders of
    // magnitude below it because the fonts are subset per receipt.
    expect(att.content.byteLength).toBeLessThan(200_000);
  });
});

describe("recorded USD reaches the receipt sender's email and attached PDF", () => {
  it.each([false, true])("uses the attempt currency in both outputs (live=%s)", async (livemode) => {
    h.livemode = livemode;
    h.responses["payment_charge_attempts:select"] = {
      data: { ...succeededAttempt(null), currency: "usd", amount_cents: 7550, stripe_livemode: livemode },
      error: null,
    };
    const result = await sendPaymentChargeReceipt({
      attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "prac-1",
    });
    expect(result.ok).toBe(true);
    expect(h.sends).toHaveLength(1);
    const sent = h.sends[0] as unknown as Sent;
    expect(sent.attachments).toHaveLength(1);
    const pdfText = await extractPdfText(sent.attachments![0]!.content);
    for (const surface of [sent.subject, sent.html, sent.text, pdfText]) {
      expect(surface).toContain("$75.50 USD");
      expect(surface).not.toContain("$75.50 CAD");
    }
    expect(sent.subject.includes("TEST MODE")).toBe(!livemode);
    expect(h.stmts.map((s) => s.key)).toContain("payment_charge_attempts:update:sent");
  });
});

describe("F32-04: a taxed card charge's emailed receipt and PDF carry the same tax rows as the in-app receipt", () => {
  const snapshot = (overrides: Record<string, unknown> = {}) => ({
    v: "1", source: "charge_attempt", method: "card", currency: "cad", amount_paid_cents: 6000, waived_cents: null,
    paid_at: "2026-08-14T10:00:00.000Z", tax_scope: "payment", bill: null, subtotal_cents: 5310, tax_cents: 690, tax_date: "2026-08-14",
    tax_registration: "123456789RT0001", tax_lines: [{ label: "hst", rate_milli_pct: 13000, tax_cents: 690 }],
    appointment_id: null, appointment_starts_at: null, service_name: null,
    client_id: CLIENT, client_name: "A", client_preferred_name: null,
    studio: { name: "Willow", legal_entity_name: null, address: null, postcare_contact_email: null, owner_email: "o@example.com", timezone: "America/Toronto" },
    ...overrides,
  });
  const issue = (raw: Record<string, unknown>) => {
    h.responses["rpc:issue_client_payment_receipt"] = {
      data: [{ result: "issued", receipt_number: 7, snapshot: raw, current_state: "current", refunds: [] }], error: null,
    };
  };
  const send = async () => {
    await sendPaymentChargeReceipt({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p" });
    const sent = h.sends[0] as unknown as Sent;
    return { sent, pdf: (await extractPdfText(sent.attachments![0]!.content)).replace(/\s+/g, " ") };
  };
  const TAX_ROWS = ["Subtotal: $53.10 CAD", "Tax: $6.90 CAD", "HST (13%): $6.90 CAD", "Tax registration: 123456789RT0001"];

  it("lists subtotal, tax, the named tax line and the registration in the email and its PDF", async () => {
    issue(snapshot());
    const { sent, pdf } = await send();
    for (const row of TAX_ROWS) expect(sent.text).toContain(row);
    for (const row of TAX_ROWS) expect(pdf).toContain(row);
    expect(sent.text).toContain("The tax shown is from the original charge record.");
    expect(sent.text).not.toContain("It is not a tax invoice");
    expect(h.stmts.find((s) => s.key === "rpc:issue_client_payment_receipt")?.payload).toEqual({
      p_studio_id: STUDIO, p_client_id: CLIENT, p_source: "charge_attempt", p_payment_id: ATTEMPT,
    });
  });

  it("a charge on a visit bill shows the bill's total, subtotal and tax, as the in-app receipt does", async () => {
    issue(snapshot({ tax_scope: "visit_bill", bill: { id: "bill-1", total_cents: 8800 }, subtotal_cents: 7788, tax_cents: 1012,
      tax_lines: [{ label: "hst", rate_milli_pct: 13000, tax_cents: 1012 }] }));
    const { sent } = await send();
    for (const row of ["Original visit total: $88.00 CAD", "Visit subtotal: $77.88 CAD", "Visit tax: $10.12 CAD", "HST (13%): $10.12 CAD",
      "Tax registration: 123456789RT0001"]) expect(sent.text).toContain(row);
    expect(sent.text).toContain("Tax figures apply to the original visit bill as a whole.");
  });

  const UNTAXED = { subtotal_cents: null, tax_cents: null, tax_date: null, tax_registration: null, tax_lines: [] };

  it("an untaxed charge's email gains only its receipt number from the frozen receipt", async () => {
    const before = await send();
    baseline();
    issue(snapshot({ ...UNTAXED, appointment_id: "ap-1", appointment_starts_at: "2026-08-14T14:00:00.000Z", service_name: "Upper lip" }));
    const after = await send();
    expect(after.sent.subject).toBe(before.sent.subject);
    expect(after.sent.text).toContain("Receipt number: 000007");
    expect(after.pdf).toContain("000007");
    expect(after.sent.text.split("\n").filter((line) => !line.startsWith("Receipt number:"))).toEqual(before.sent.text.split("\n"));
    for (const surface of [after.sent.text, after.sent.html, after.pdf]) expect(surface).not.toContain("Upper lip");
  });

  it("emails the names and contact the receipt was issued with, after the client and studio are renamed", async () => {
    issue(snapshot({ ...UNTAXED, client_name: "Issued Client", client_preferred_name: "Issy",
      studio: { ...snapshot().studio, name: "Issued Studio", postcare_contact_email: "issued@example.com" } }));
    const { sent, pdf } = await send();
    for (const surface of [sent.text, sent.html, pdf]) {
      for (const value of ["Issy", "Issued Studio", "issued@example.com"]) expect(surface).toContain(value);
      expect(surface).not.toContain("Willow");
    }
  });

  it("emails the legal name the receipt was issued with, not the one recorded now", async () => {
    issue(snapshot({ ...UNTAXED }));
    h.responses["signed-in:payment_receipts"] = { data: { client_legal_name: "Issued Legal Name" }, error: null };
    h.responses["signed-in:client_legal_identities"] = { data: { legal_given_name: "Edited", legal_family_name: "Later" }, error: null };
    const { sent, pdf } = await send();
    for (const surface of [sent.text, sent.html, pdf]) {
      expect(surface).toContain("Issued Legal Name");
      expect(surface).not.toContain("Edited");
    }
  });

  it("a receipt issued with no legal name gains no Client row when one is recorded later", async () => {
    issue(snapshot({ ...UNTAXED }));
    h.responses["signed-in:payment_receipts"] = { data: { client_legal_name: null }, error: null };
    h.responses["signed-in:client_legal_identities"] = { data: { legal_given_name: "Edited", legal_family_name: "Later" }, error: null };
    expect((await send()).sent.text).not.toContain("Client:");
  });

  // Constraint: G1, a charge that records tax never emails an untaxed receipt; the claim is released.
  const taxedAttempt = (overrides: Record<string, unknown> = {}) => {
    h.responses["payment_charge_attempts:select"] = { data: { ...succeededAttempt(null), tax_settings_id: "settings-1",
      tax_date: "2026-08-14", subtotal_cents: 5310, tax_cents: 690, visit_bill_id: null, ...overrides }, error: null };
  };
  const expectHeld = async () => {
    const res = await sendPaymentChargeReceipt({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: "p" });
    expect(res).toMatchObject({ ok: false, reason: "receipt_pdf_unavailable" });
    expect(h.sends).toHaveLength(0);
    expect(h.stmts.filter((x) => x.key.startsWith("payment_charge_attempts:update:")).map((x) => x.key))
      .toEqual(["payment_charge_attempts:update:sending", "payment_charge_attempts:update:null"]);
    expect(h.alerts).toEqual([expect.objectContaining({ event: "payment_receipt_tax_unavailable", studioId: STUDIO })]);
    expect(JSON.stringify(h.alerts)).not.toContain("c@example.com");
  };

  it("a taxed charge whose frozen receipt cannot be read sends nothing, releases the claim and alerts", async () => {
    taxedAttempt();
    await expectHeld();
  });

  it("a taxed charge whose frozen tax does not add up, or belongs to another client, sends nothing", async () => {
    for (const raw of [snapshot({ subtotal_cents: 5000 }), snapshot({ client_id: "client-2" })]) {
      baseline();
      taxedAttempt();
      issue(raw);
      await expectHeld();
    }
  });

  it("a charge on a visit bill with no readable frozen receipt sends nothing", async () => {
    taxedAttempt({ tax_settings_id: null, tax_date: null, subtotal_cents: null, tax_cents: null, visit_bill_id: "bill-1" });
    await expectHeld();
  });

  it("an untaxed charge with no frozen receipt still sends, without tax rows", async () => {
    taxedAttempt({ tax_settings_id: null, tax_date: null, subtotal_cents: null, tax_cents: null });
    const { sent } = await send();
    expect(sent.text).toContain("$60.00 CAD");
    for (const row of TAX_ROWS) expect(sent.text).not.toContain(row);
  });
});
