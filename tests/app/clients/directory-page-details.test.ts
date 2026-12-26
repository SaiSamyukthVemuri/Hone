import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DirectoryFilter, DirectoryPage, DirectorySort } from "@/lib/clients/directory-query";

const client = {
  id: "c1", name: "Zachary Quill", preferred_name: "Mia Bern",
  pronouns: null, phone: null, email: null, archived_at: null,
};
const visitAt = new Date(Date.now() - 86_400_000).toISOString();
const clients = vi.fn(() => [client]);
const earlier = Array.from({ length: 25 }, (_, i) => ({ ...client, id: `other-${i}`, preferred_name: "Ana" }));
let unavailable: "appointments" | "client_intake_forms" | undefined;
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
      const q: Record<string, unknown> = { error: null };
      for (const m of ["select", "eq", "neq", "is", "not", "lte", "gte", "lt", "order", "limit"]) q[m] = () => q;
      q.in = (column: string, ids: string[]) => {
        if (column === "client_id") clientIds = ids;
        if (table === "clients" && column === "id") {
          q.data = ids.map((id) => ({
            id,
            session: id === client.id ? [{ started_at: visitAt }] : [],
            appointment: [],
          }));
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
          return { data: [{ client_id: "c1", status: "submitted", created_at: "2026-01-01T10:00:00Z" }], error: null };
        }
        if (table === "sessions") return { data: [{ client_id: "c1", started_at: visitAt }], error: null };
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
describe("directory page details after sorting and filtering", () => {
  it("keeps page two and its appointment when the intake read fails", async () => {
    unavailable = "client_intake_forms";
    clients.mockReturnValueOnce([client, ...earlier]);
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
  it("loads an off-page overview without adding the client to the page or exposing search names", async () => {
    clients.mockReturnValueOnce([client, ...earlier]);
    const tree = await ClientsPage({ searchParams: Promise.resolve({ client: "c1" }) });
    const data = findElement(tree, DirectoryResults)?.props.data as DirectoryPage;
    expect(data).toMatchObject({ page: 1, total: 26, firstIndex: 1, lastIndex: 25 });
    expect(data.rows.map((r) => r.id)).toEqual(earlier.map((r) => r.id).sort());
    const overview = findElement(tree, ClientOverview);
    expect(overview?.props).toMatchObject({
      row: { id: "c1", next: { state: "scheduled" }, intake: "awaiting_review" },
      lastVisit: { kind: "at", iso: visitAt },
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
    clients.mockReturnValueOnce([client, earlier[0]]);
    const tree = await ClientsPage({ searchParams: Promise.resolve(params) });
    const data = findElement(tree, DirectoryResults)?.props.data as DirectoryPage;
    expect(data.rows.map((r) => r.id)).toEqual(ids);
    expect(data.total).toBe(ids.length);
  });
  it("keeps the name fallback and intake details when next appointments are unavailable", async () => {
    unavailable = "appointments";
    clients.mockReturnValueOnce([client, earlier[0]]);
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
