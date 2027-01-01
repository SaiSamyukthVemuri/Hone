import { beforeEach, expect, it, vi } from "vitest";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, PDFFont, PDFPage } from "pdf-lib";
import { loadReceiptFontBytes } from "@/lib/billing/receipt-fonts";
import { wrapReceiptText } from "@/lib/billing/receipt-pdf";
import { formPdf, intakeLines } from "@/lib/portal/form-pdf";
import { GET } from "@/app/portal/documents/[kind]/[id]/route";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(), identity: vi.fn(), from: vi.fn(), eq: vi.fn(), query: vi.fn(), rpc: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: mocks.auth }));
vi.mock("@/lib/portal/queries", () => ({ getPortalIdentity: mocks.identity }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));

const id = "00000000-0000-4000-8000-000000000001";
const get = (kind: string, key = id) => GET(new Request("https://example.test"), { params: Promise.resolve({ kind, id: key }) });
const intake = { submitted_at: "2026-12-01T12:00:00Z", questionnaire_snapshot: null, responses: { preferred_name: "Zoë", practitioner_notes: "internal" } };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ok:true,session:{studioId:"studio",clientId:"client"}});
  mocks.identity.mockResolvedValue({studio:{name:"Studio"}});
  mocks.from.mockReturnValue({ select: vi.fn().mockReturnThis(), eq: mocks.eq.mockReturnThis(),
    in: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), maybeSingle: mocks.query });
  mocks.query.mockResolvedValue({data:null});
  mocks.rpc.mockResolvedValue({data:[],error:null});
});

it.each(["consent","intake"])("scopes %s to session and record",async kind=>{
  expect((await get(kind)).status).toBe(404);
  expect(mocks.eq).toHaveBeenCalledWith("studio_id","studio");
  expect(mocks.eq).toHaveBeenCalledWith("client_id","client");
  expect(mocks.eq).toHaveBeenCalledWith("id",id);
});
it("scopes a receipt to session and record",async()=>{
  expect((await get("receipt")).status).toBe(404);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("issue_client_payment_receipts", expect.objectContaining({
    p_studio_id: "studio", p_client_id: "client", p_payment_ids: [id],
  }));
});
it("rejects missing sessions and malformed ids before reading documents",async()=>{
  mocks.auth.mockResolvedValue({ok:false});
  for(const kind of ["intake","receipt","consent"]) expect((await get(kind)).status).toBe(404);
  expect((await get("intake","bad")).status).toBe(404);
  expect(mocks.from).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});
it("prints known questions only and refuses unknown snapshots",()=>{
  const rows = JSON.stringify(intakeLines(intake));
  expect(rows).toContain("Zoë");
  expect(rows).not.toContain("internal");
  expect(() => intakeLines({...intake,questionnaire_snapshot:{}})).toThrow();
});
it("downloads an uncached individual intake PDF",async()=>{
  mocks.query.mockResolvedValue({data:intake});
  const result=await get("intake");
  expect(result.headers.get("Cache-Control")).toContain("no-store");
  expect(result.headers.get("Content-Type")).toBe("application/pdf");
  expect((await PDFDocument.load(await result.arrayBuffer())).getPageCount()).toBe(1);
});
it("paginates long answers",async()=>{
  const pdf=await formPdf([{text:"Réponse\n".repeat(90)}]);
  expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThan(1);
});
it("never lets a shared cache keep a document or a refusal",async()=>{
  const cached = async (kind: string) => (await get(kind)).headers.get("Cache-Control");
  for (const kind of ["intake","consent","receipt"]) expect(await cached(kind)).toBe("private, no-store");
  mocks.auth.mockResolvedValue({ok:false});
  expect(await cached("consent")).toBe("private, no-store");
  mocks.auth.mockResolvedValue({ok:true,session:{studioId:"studio",clientId:"client"}});
  mocks.query.mockRejectedValueOnce(new Error("read failed"));
  const failed = await get("intake");
  expect(failed.status).toBe(503);
  expect(failed.headers.get("Cache-Control")).toBe("private, no-store");
});
it("downloads a signed consent only from the session's own studio and client",async()=>{
  mocks.query.mockResolvedValue({data:{template_title_snapshot:"Treatment consent",template_body_snapshot:"Body",
    template_version:2,response:"agree",response_label_snapshot:"I agree",signature_name:"Lee Example",signed_at:"2026-12-01T12:00:00Z"}});
  const result = await get("consent");
  expect(result.status).toBe(200);
  expect(result.headers.get("Cache-Control")).toBe("private, no-store");
  expect(result.headers.get("Content-Disposition")).toMatch(/^attachment;/);
  expect(mocks.from).toHaveBeenCalledWith("client_consent_signatures");
  expect(mocks.eq.mock.calls).toEqual(expect.arrayContaining([["studio_id","studio"],["client_id","client"],["id",id]]));
});
it("keeps the signed text and full-font line breaks down to one font unit", async () => {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const regular = await pdf.embedFont(loadReceiptFontBytes("sans"), { subset: true });
  const bold = await pdf.embedFont(loadReceiptFontBytes("sansBold"), { subset: true });
  const prefix = "AV To office efficient fi fl ff ffi ffl ";
  const fits = prefix + "n".repeat(5) + "@".repeat(20) + "A".repeat(9);
  const spills = prefix + "W".repeat(20) + "@".repeat(6) + "x".repeat(6);
  expect(regular.widthOfTextAtSize(fits, 11)).toBeCloseTo(499.995117, 5);
  expect(regular.widthOfTextAtSize(spills, 11)).toBeCloseTo(500.000488, 5);
  const paragraphs = [
    fits, spills, "", "  a  b    c   ", "office  ".repeat(20),
    "e\u0301cole\u00a0Zoë Ναι Согласие ".repeat(6), "ffi".repeat(55) + " end",
  ];
  mocks.query.mockResolvedValue({ data: {
    template_title_snapshot: fits, template_body_snapshot: paragraphs.join("\r\n").replace("b    c", "b\tc"),
    template_version: 2, response: "agree", response_label_snapshot: "I agree",
    signature_name: "Lee Example", signed_at: "2026-12-01T12:00:00Z",
  } });
  const draw = vi.spyOn(PDFPage.prototype, "drawText");
  try {
    const result = await get("consent");
    expect(result.status).toBe(200);
    expect(draw.mock.calls.map(([text]) => text)).toEqual([
      "Studio", ...wrapReceiptText(fits, bold, 11, 500), "Version 2",
      ...paragraphs.flatMap(text => wrapReceiptText(text, regular, 11, 500)),
      "I agree", "Lee Example", "Tue, 01 Dec 2026 12:00:00 GMT",
    ]);
  } finally {
    draw.mockRestore();
  }
});
it("refuses the whole consent when a later paragraph has an unsupported glyph", async () => {
  mocks.query.mockResolvedValue({ data: {
    template_title_snapshot: "Consent", template_version: 1,
    template_body_snapshot: "office ".repeat(100) + "\n漢",
    response: "agree", signature_name: "Lee Example", signed_at: "2026-12-01T12:00:00Z",
  } });
  const result = await get("consent");
  expect(result.status).toBe(503);
  expect(result.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await result.text()).toBe("Download unavailable. Please contact your studio.");
});
it("reuses measured words within a form and measures them again for the next document", async () => {
  const text = Array.from({ length: 10 }, (_, i) => `${i}. I can ask about my care before I sign.`).join("\n");
  const measure = vi.spyOn(PDFFont.prototype, "widthOfTextAtSize");
  try {
    for (let i = 0; i < 2; i++) {
      measure.mockClear();
      await formPdf([{ text }]);
      const characters = measure.mock.calls.reduce((sum, [run]) => sum + run.length, 0);
      expect(characters).toBeGreaterThan(0);
      expect(characters).toBeLessThan(text.length);
    }
  } finally {
    measure.mockRestore();
  }
});
it("only offers a submitted, undeleted intake",async()=>{
  const filters = { in: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis() };
  mocks.from.mockReturnValue({ select: vi.fn().mockReturnThis(), eq: mocks.eq.mockReturnThis(), ...filters, maybeSingle: mocks.query });
  mocks.query.mockResolvedValue({data:{...intake,submitted_at:null}});
  expect((await get("intake")).status).toBe(404);
  expect(filters.in).toHaveBeenCalledWith("status",["submitted","reviewed"]);
  expect(filters.is).toHaveBeenCalledWith("deleted_at",null);
});
