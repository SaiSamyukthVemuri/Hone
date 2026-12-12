import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const CLIENT = "client-1";
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "prac-1", role: "owner", display_name: "Owner", email: "owner@example.test" },
    studio: { id: "studio-1", name: "Studio", slug: "studio", timezone: "UTC" },
  }),
  getClientsForStudio: async () => [{ id: CLIENT, name: "Zachary Quill", preferred_name: "Mia Bern" }],
}));
vi.mock("@/lib/record-keeping/queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/record-keeping/queries")>()),
  getClientProcedureRecords: async () => [{
    sessionId: "session-1", clientId: CLIENT, startedAt: "2026-12-01T15:00:00.000Z", modality: "electrolysis",
    clientName: "Zachary Quill", dateOfBirth: null, phone: null, email: null, address: null, operatorName: "Owner",
    practitionerId: "prac-1", aftercareExplainedAt: null, areas: [],
  }],
}));
vi.mock("@/lib/clients/print-identity", () => ({
  readPrintIdentities: async () => ({
    ok: true,
    byClient: new Map([[CLIENT, { preferred_name: "Mia Bern", legal_name: "Theodore Vance" }]]),
  }),
}));
vi.mock("@/lib/images/linked-photo-counts", () => ({ loadLinkedPhotoCounts: async () => null, linkedPhotoLine: () => null }));
const { default: RecordsPrintPage } = await import("@/app/(app)/records/print/page");
const render = async (sp: Record<string, string>) =>
  renderToStaticMarkup(await RecordsPrintPage({ searchParams: Promise.resolve(sp) }));
describe("the printed procedure register names the client by the legal name only (D2)", () => {
  it.each([
    ["every client", { section: "procedures" }],
    ["one client", { section: "procedures", clientId: CLIENT }],
  ])("%s: the legal name is printed; the preferred and the stored names are not, in text or attributes", async (_label, sp) => {
    const html = await render(sp);
    expect(html).toContain("Theodore Vance");
    expect(html).not.toMatch(/Mia|Bern/);
    expect(html).not.toMatch(/Zachary|Quill/);
  });
});
