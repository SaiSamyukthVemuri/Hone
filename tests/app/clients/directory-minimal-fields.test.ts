import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
const FULL_ROW = {
  id: "c1", studio_id: "studio-1", name: "Zachary Quill", preferred_name: "Mia Bern", pronouns: "they/them",
  phone: "+1 555 0100", email: "visible@example.test", address: "SENTINEL-address",
  date_of_birth: "SENTINEL-dob", sms_phone: "SENTINEL-sms-phone",
  fitzpatrick_type: 4, skin_notes: "SENTINEL-skin", allergies: "SENTINEL-allergies",
  emergency_contact_name: "SENTINEL-ec-name", emergency_contact_phone: "SENTINEL-ec-phone",
  contraindications: "SENTINEL-contraindications", photo_consent: true, notes: "SENTINEL-notes",
  created_at: "SENTINEL-created", created_by: "SENTINEL-created-by",
  archived_at: null, archived_by: "SENTINEL-archived-by",
  sms_consent_at: "SENTINEL-consent-at", sms_consent_source: "SENTINEL-consent-src",
  sms_opted_out_at: null, sms_opt_out_source: null, normalized_email: "SENTINEL-normalized",
};
const clients = vi.fn(() => [FULL_ROW]);
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    studio: { id: "studio-1" },
    practitioner: { id: "p1", role: "owner" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      let afterColumn: string | undefined;
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "neq", "is", "not", "in", "lte", "gte", "lt", "order"]) q[m] = () => q;
      q.gt = (column: string) => { afterColumn = column; return q; };
      q.range = async () => {
        if (table === "appointments" && afterColumn === "starts_at") {
          return { data: [{ client_id: "c1", starts_at: "2030-01-02T10:00:00Z" }], error: null };
        }
        if (table === "client_intake_forms") return { data: null, error: { code: "unavailable" } };
        return { data: table === "clients" && !afterColumn ? clients() : [], error: null };
      };
      return q;
    },
  }),
}));
vi.mock("@/components/pending-link", () => ({ PendingLink: () => null }));
vi.mock("@/components/pending-button", () => ({ PendingButton: () => null }));
vi.mock("@/components/formatted-date-time", () => ({ FormattedDateTime: () => null }));
vi.mock("@/app/(app)/clients/[id]/actions", () => ({ unarchiveClientAction: async () => {} }));
import ClientsPage from "@/app/(app)/clients/page";
import { DirectoryResults } from "@/app/(app)/clients/ClientsDirectory";
function findElement(node: ReactNode, type: unknown): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const element = node as ReactElement<Record<string, unknown>>;
  if (element.type === type) return element;
  return findElement(element.props.children as ReactNode, type);
}
describe("DAT-001 /clients hands its components only what it renders", () => {
  it("passes the projected row fields and no other client value", async () => {
    const tree = await ClientsPage({ searchParams: Promise.resolve({}) });
    const results = findElement(tree, DirectoryResults);
    expect(results).not.toBeNull();
    const data = results!.props.data as { rows: Array<Record<string, unknown>>; total: number };
    expect(data.total).toBe(1);
    expect(Object.keys(data.rows[0]).sort()).toEqual([
      "archivedAt", "displayName", "email", "id", "intake", "next", "phone", "pronouns",
    ]);
    expect(data.rows[0]).toMatchObject({
      id: "c1", displayName: "Mia Bern", pronouns: "they/them",
      phone: "+1 555 0100", email: "visible@example.test",
    });
    expect(JSON.stringify(results!.props)).not.toContain("SENTINEL");
    expect(JSON.stringify(results!.props)).not.toContain("Zachary");
    expect(JSON.stringify(results!.props)).not.toContain("Quill");
  });
  it("keeps page two and its appointment when the intake read fails", async () => {
    clients.mockReturnValueOnce([
      FULL_ROW,
      ...Array.from({ length: 25 }, (_, i) => ({ ...FULL_ROW, id: `other-${i}`, preferred_name: "Ana" })),
    ]);
    const tree = await ClientsPage({ searchParams: Promise.resolve({ page: "2" }) });
    expect(findElement(tree, DirectoryResults)?.props.data).toMatchObject({
      page: 2,
      total: 26,
      nextUnavailable: false,
      intakeUnavailable: true,
      rows: [{
        id: "c1",
        next: { state: "scheduled", startsAt: "2030-01-02T10:00:00Z" },
        intake: "unavailable",
      }],
    });
  });
});
