import { beforeEach, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { formPdf, intakeLines } from "@/lib/portal/form-pdf";
import { GET } from "@/app/portal/documents/[kind]/[id]/route";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(), identity: vi.fn(), from: vi.fn(), eq: vi.fn(), query: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: mocks.auth }));
vi.mock("@/lib/portal/queries", () => ({ getPortalIdentity: mocks.identity }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ from: mocks.from }) }));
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
});

it.each(["consent","intake","receipt"])("scopes %s to session and record",async kind=>{
  expect((await get(kind)).status).toBe(404);
  expect(mocks.eq).toHaveBeenCalledWith("studio_id","studio");
  expect(mocks.eq).toHaveBeenCalledWith("client_id","client");
  expect(mocks.eq).toHaveBeenCalledWith("id",id);
});
it("rejects missing sessions and malformed ids before reading documents",async()=>{
  mocks.auth.mockResolvedValue({ok:false});
  for(const kind of ["intake","receipt","consent"]) expect((await get(kind)).status).toBe(404);
  expect((await get("intake","bad")).status).toBe(404);
  expect(mocks.from).not.toHaveBeenCalled();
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
