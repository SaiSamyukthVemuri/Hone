import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DirectoryFilter, DirectoryPage, DirectorySort } from "@/lib/clients/directory-query";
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
const earlier = Array.from({ length: 25 }, (_, i) => ({ ...FULL_ROW, id: `other-${i}`, preferred_name: "Ana" }));
const LAST_VISIT = "2026-01-01T10:00:00Z";
let unavailable: "appointments" | "client_intake_forms" | "last visits" | undefined;
beforeEach(() => { unavailable = undefined; });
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
      let clientIds: string[] | undefined;
      const q: Record<string, unknown> = {};
      let inWindow = true;
      for (const m of ["select", "limit", "eq", "neq", "is", "not", "lte", "order"]) q[m] = () => q;
      q.gte = (_: string, from: string) => { inWindow = LAST_VISIT >= from; return q; };
      q.lt = (_: string, before: string) => { inWindow = LAST_VISIT < before; return q; };
      q.in = (column: string, ids: string[]) => {
        if (column === "client_id") clientIds = ids;
        if (column === "id") {
          q.then = (resolve: (r: unknown) => unknown) => Promise.resolve(unavailable === "last visits" ? { data: null, error: { code: "unavailable" } } : {
            data: ids.map((id) => ({ id, session: id === "c1" && inWindow ? [{ started_at: LAST_VISIT }] : [], appointment: [] })),
            error: null,
          }).then(resolve);
        }
        return q;
      };
      q.gt = (column: string) => { afterColumn = column; return q; };
      q.range = async () => {
        if (table === unavailable) return { data: null, error: { code: "unavailable" } };
        if (clientIds && !clientIds.includes("c1")) return { data: [], error: null };
        if (table === "appointments" && afterColumn === "starts_at") {
          return { data: [{ client_id: "c1", starts_at: "2030-01-02T10:00:00Z" }], error: null };
        }
        if (table === "client_intake_forms") {
          return { count: 1, data: [{ client_id: "c1", status: "submitted", created_at: "2026-01-01T10:00:00Z" }], error: null };
        }
        if (table === "sessions") return { data: [{ client_id: "c1", started_at: LAST_VISIT }], error: null };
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
import { ClientOverview, DirectoryResults } from "@/app/(app)/clients/ClientsDirectory";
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
    expect(results!.props.lastVisits).toEqual(new Map([["c1", LAST_VISIT]]));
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
    unavailable = "client_intake_forms";
    clients.mockReturnValueOnce([FULL_ROW, ...earlier]);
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
  it("shows the last visit as unavailable, never as no visit, when its read fails", async () => {
    unavailable = "last visits";
    const tree = await ClientsPage({ searchParams: Promise.resolve({ client: "c1" }) });
    expect(findElement(tree, DirectoryResults)?.props).toMatchObject({ lastVisits: null, data: { total: 1 } });
    const overview = findElement(findElement(tree, DirectoryResults)?.props.overview as ReactNode, ClientOverview);
    expect(overview?.props.lastVisit).toEqual({ kind: "unavailable" });
  });
  it("loads an off-page overview without adding the client to the page or exposing search names", async () => {
    clients.mockReturnValueOnce([FULL_ROW, ...earlier]);
    const tree = await ClientsPage({ searchParams: Promise.resolve({ client: "c1" }) });
    const data = findElement(tree, DirectoryResults)?.props.data as DirectoryPage;
    expect(data).toMatchObject({ page: 1, total: 26, firstIndex: 1, lastIndex: 25 });
    expect(data.rows.map((r) => r.id)).toEqual(earlier.map((r) => r.id).sort());
    const overview = findElement(tree, ClientOverview);
    expect(overview?.props).toMatchObject({
      row: { id: "c1", next: { state: "scheduled" }, intake: "awaiting_review" },
      lastVisit: { kind: "at", iso: LAST_VISIT },
    });
    expect(overview?.props.row).not.toHaveProperty("searchNames");
  });
  const activeSorts = {
    name: ["other-0", "c1"],
    next: ["c1", "other-0"],
    lastvisit: ["c1", "other-0"],
  } satisfies Record<Exclude<DirectorySort, "archived">, string[]>;
  const filters = {
    no_upcoming: ["other-0"],
    intake_review: ["c1"],
  } satisfies Record<DirectoryFilter, string[]>;
  it.each([
    ...Object.entries(activeSorts).map(([sort, ids]) => ({ params: { sort }, ids })),
    ...Object.entries(filters).map(([filter, ids]) => ({ params: { filter }, ids })),
    { params: { lastvisit: "none" }, ids: ["other-0"] },
  ])("keeps membership and order for $params when details arrive", async ({ params, ids }) => {
    clients.mockReturnValueOnce([FULL_ROW, earlier[0]]);
    const tree = await ClientsPage({ searchParams: Promise.resolve(params) });
    const data = findElement(tree, DirectoryResults)?.props.data as DirectoryPage;
    expect(data.rows.map((r) => r.id)).toEqual(ids);
    expect(data.total).toBe(ids.length);
  });
  it("keeps the name fallback and intake details when next appointments are unavailable", async () => {
    unavailable = "appointments";
    clients.mockReturnValueOnce([FULL_ROW, earlier[0]]);
    const tree = await ClientsPage({ searchParams: Promise.resolve({ sort: "next" }) });
    expect(findElement(tree, DirectoryResults)?.props.data).toMatchObject({
      sortDegraded: true,
      nextUnavailable: true,
      intakeUnavailable: false,
      rows: [
        { id: "other-0", next: { state: "unavailable" } },
        { id: "c1", next: { state: "unavailable" }, intake: "awaiting_review" },
      ],
    });
  });
});
