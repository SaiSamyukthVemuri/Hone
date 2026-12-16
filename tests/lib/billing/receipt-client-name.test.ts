import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildReceiptDocument, type ReceiptFacts } from "@/lib/billing/receipt-document";
import { extractPdfText } from "./helpers/pdf-text";
const FACTS: ReceiptFacts = {
  studioName: "Willow",
  studioContactEmail: "hello@example.test",
  clientName: "Mia Bern",
  reasonLabel: "Session payment",
  amountCents: 6000,
  currencyCode: "cad",
  paidAt: new Date("2026-08-14T10:00:00.000Z"),
  livemode: true,
  settlement: { kind: "card", last4: "4242", stripePaymentIntentId: "pi_1", stripeChargeId: "ch_1" },
};
const rowLabels = (doc: ReturnType<typeof buildReceiptDocument>) => doc.detailRows.map((r) => r.label);
describe("receipt document: the Client row", () => {
  it.each([true, false])("livemode=%s: a document client name adds ONE Client row, straight after Studio", (livemode) => {
    const doc = buildReceiptDocument({ ...FACTS, livemode, documentClientName: "Mia Bern" });
    const labels = rowLabels(doc);
    expect(labels.filter((l) => l === "Client")).toHaveLength(1);
    expect(labels.indexOf("Client")).toBe(labels.indexOf("Studio") + 1);
    expect(doc.detailRows.find((r) => r.label === "Client")).toEqual({ label: "Client", value: "Mia Bern", monospace: false });
  });
  it.each([[undefined], [null], [""], ["   "]])("no document client name (%j) adds NO row", (documentClientName) => {
    for (const livemode of [true, false]) {
      const before = buildReceiptDocument({ ...FACTS, livemode });
      const after = buildReceiptDocument({ ...FACTS, livemode, documentClientName });
      expect(after).toEqual(before);
      expect(rowLabels(after)).not.toContain("Client");
    }
  });
  it("the approved wording is untouched: with the Client row removed, the document equals the one without it (no claimability wording added)", () => {
    const withRow = buildReceiptDocument({ ...FACTS, documentClientName: "Mia Bern" });
    const without = buildReceiptDocument(FACTS);
    expect({ ...withRow, detailRows: withRow.detailRows.filter((r) => r.label !== "Client") }).toEqual(without);
    expect(JSON.stringify(withRow.detailRows.find((r) => r.label === "Client"))).not.toMatch(/claim|reimburs|insurance|eligible/i);
  });
});
const h = vi.hoisted(() => ({
  hasPreferredColumn: true,
  preferred: "Mia Bern" as string | null,
  stored: "Zachary Quill",
  sends: [] as Array<Record<string, unknown>>,
  selects: [] as string[],
  legalReads: 0,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined }));
vi.mock("@/lib/email/send-appointment", () => ({
  sendEmailSafely: async (opts: Record<string, unknown>) => {
    h.sends.push(opts);
    return { ok: true };
  },
}));
vi.mock("@/lib/supabase/server", async () => ({
  createClient: async () => (await import("@/lib/supabase/admin-server")).createAdminClient(),
}));
vi.mock("@/lib/clients/legal-identity", async (orig) => ({
  ...(await orig<typeof import("@/lib/clients/legal-identity")>()),
  readLegalIdentity: async () => {
    h.legalReads += 1;
    return { ok: true, value: { legal_given_name: "Theodore", legal_middle_name: null, legal_family_name: "Vance" } };
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      let op = "select";
      let cols = "";
      const q: Record<string, unknown> = {};
      const result = () => {
        if (op === "update") return { data: [{ id: "att-1" }], error: null };
        if (table === "payment_charge_attempts") {
          return {
            data: {
              id: "att-1", studio_id: "studio-1", client_id: "client-1", charge_reason: "session_payment",
              amount_cents: 6000, currency: "cad", status: "succeeded", stripe_livemode: true,
              stripe_payment_intent_id: "pi_live_1", stripe_charge_id: "ch_live_1",
              charged_at: "2026-08-14T10:00:00.000Z", client_payment_method_id: "cpm-1",
              receipt_status: null, receipt_sent_at: null, receipt_email_to: null,
            },
            error: null,
          };
        }
        if (table === "clients") {
          h.selects.push(cols);
          if (cols.includes("preferred_name") && !h.hasPreferredColumn) {
            return { data: null, error: { code: "42703", message: "column clients.preferred_name does not exist" } };
          }
          return {
            data: {
              id: "client-1", studio_id: "studio-1", name: h.stored, email: "c@example.test",
              ...(cols.includes("preferred_name") ? { preferred_name: h.preferred } : {}),
            },
            error: null,
          };
        }
        if (table === "studios") {
          return { data: { id: "studio-1", name: "Willow", owner_email: "o@example.test", postcare_contact_email: null }, error: null };
        }
        if (table === "client_payment_methods") return { data: { last4: "4242" }, error: null };
        return { data: null, error: null };
      };
      q.select = (c?: string) => { cols = c ?? cols; return q; };
      q.update = () => { op = "update"; return q; };
      q.eq = () => q;
      q.or = () => q;
      q.is = () => q;
      q.order = () => q;
      q.maybeSingle = async () => result();
      q.then = (resolve: (v: unknown) => unknown) => resolve(result());
      return q;
    },
  }),
}));
import { sendPaymentChargeReceipt } from "@/lib/billing/payment-receipt";
import { loadPaymentReceiptView } from "@/lib/billing/payment-receipt-view";
const send = () => sendPaymentChargeReceipt({ attemptId: "att-1", studioId: "studio-1", practitionerId: "p-1" });
const STORED = /Zachary|Quill/;
const LEGAL = /Theodore|Vance/;
async function sentSurfaces(): Promise<string[]> {
  const mail = h.sends[0];
  const attachments = mail.attachments as Array<{ content: Buffer }>;
  return [String(mail.subject), String(mail.html), String(mail.text), await extractPdfText(attachments[0].content)];
}
beforeEach(() => {
  h.hasPreferredColumn = true;
  h.preferred = "Mia Bern";
  h.stored = "Zachary Quill";
  h.sends = [];
  h.selects = [];
  h.legalReads = 0;
});
describe("sendPaymentChargeReceipt: the preferred name everywhere (D1)", () => {
  it("greets with the preferred name and names the client by it, in the email AND the PDF; neither the stored nor the legal name appears", async () => {
    const res = await send();
    expect(res.ok).toBe(true);
    const [subject, html, text, pdf] = await sentSurfaces();
    expect(text).toContain("Hi Mia Bern,");
    expect(text).toContain("Client: Mia Bern");
    expect(pdf).toContain("Mia Bern");
    for (const surface of [subject, html, text, pdf]) {
      expect(surface).not.toMatch(STORED);
      expect(surface).not.toMatch(LEGAL);
    }
  });
  it("reads no legal name at all", async () => {
    await send();
    expect(h.legalReads).toBe(0);
    expect(h.selects.join(" ")).not.toMatch(/legal/);
  });
  it("no preferred name: the stored name greets and names the client; the legal name still never appears", async () => {
    h.preferred = null;
    await send();
    const [, html, text, pdf] = await sentSurfaces();
    expect(text).toContain("Hi Zachary Quill,");
    expect(text).toContain("Client: Zachary Quill");
    for (const surface of [html, text, pdf]) expect(surface).not.toMatch(LEGAL);
  });
  it("before 0258 (no preferred_name column): the read retries without it and the stored name is used", async () => {
    h.hasPreferredColumn = false;
    await send();
    expect(h.selects).toHaveLength(2);
    expect(h.selects[0]).toContain("preferred_name");
    expect(h.selects[1]).not.toContain("preferred_name");
    expect(String(h.sends[0].text)).toContain("Hi Zachary Quill,");
  });
  it("a preferred name the bundled fonts cannot draw falls back to no name, never the stored name, and the receipt still goes", async () => {
    h.preferred = "Mia 田中";
    const res = await send();
    expect(res.ok).toBe(true);
    const [subject, html, text, pdf] = await sentSurfaces();
    expect(text).toContain("Hi there,");
    expect(text).not.toContain("Client:");
    expect(text).not.toContain("田");
    for (const surface of [subject, html, text, pdf]) {
      expect(surface).not.toMatch(STORED);
      expect(surface).not.toMatch(LEGAL);
    }
  });
  it("a stored name the fonts cannot draw, with no preferred name, is refused exactly as before", async () => {
    h.preferred = null;
    h.stored = "田中";
    const res = await send();
    expect(res.ok).toBe(false);
    expect(h.sends).toHaveLength(0);
  });
});
describe("loadPaymentReceiptView: the owner's on-screen receipt matches (D1)", () => {
  const view = () =>
    loadPaymentReceiptView({ viewer: { role: "owner" }, studioId: "studio-1", clientId: "client-1", attemptId: "att-1" });
  it("names the client by the preferred name; neither the stored nor the legal name appears", async () => {
    const r = await view();
    if (!r.ok) throw new Error(r.reason);
    expect(r.document.greeting).toBe("Hi Mia Bern,");
    expect(r.document.detailRows.find((row) => row.label === "Client")?.value).toBe("Mia Bern");
    const all = JSON.stringify(r.document);
    expect(all).not.toMatch(STORED);
    expect(all).not.toMatch(LEGAL);
    expect(h.legalReads).toBe(0);
  });
});
