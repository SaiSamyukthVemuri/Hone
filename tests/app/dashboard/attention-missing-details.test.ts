import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/dashboard/attention-actions", () => ({ dismissAttentionAction: vi.fn(), restoreAttentionAction: vi.fn() }));
vi.mock("@/lib/dashboard/attention-dismissal-store", () => ({ loadMyDismissals: vi.fn(async () => ({ ok: false })) }));
vi.mock("@/lib/dashboard/dismissals-gate", () => ({ dashboardDismissalsEnabled: () => false }));
vi.mock("@/lib/dashboard/unpaid-gate", () => ({ dashboardUnpaidEnabled: () => false }));
vi.mock("next/link", () => ({
  default: (p: { href: string; children?: unknown }) => createElement("a", { href: p.href }, p.children as never),
  useLinkStatus: () => ({ pending: false }),
}));

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  fails: "" as string,
  studiosAsked: [] as unknown[],
}));

// An in-memory stand-in for the reads: it applies the studio filter like the database does, so a row of another studio only appears if the code forgets to ask for its own.
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const tests: Array<(r: Row) => boolean> = [];
      const q: Record<string, unknown> = {};
      for (const m of ["select", "order", "limit", "gte", "lt"]) q[m] = () => q;
      q.eq = (column: string, value: unknown) => {
        if (column === "studio_id") db.studiosAsked.push(value);
        tests.push((r) => r[column] === value);
        return q;
      };
      q.is = (column: string, value: unknown) => {
        tests.push((r) => (r[column] ?? null) === value);
        return q;
      };
      q.in = (column: string, values: unknown[]) => {
        tests.push((r) => values.includes(r[column]));
        return q;
      };
      q.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve(
          db.fails === table
            ? { data: null, error: { code: "XX000" } }
            : {
                data: (db.tables[table] ?? [])
                  .filter((r) => tests.every((t) => t(r)))
                  .map((r) =>
                    table === "sessions"
                      ? {
                          ...r,
                          clients: (db.tables.clients ?? []).find((c) => c.id === r.client_id) ?? null,
                          laser_entries: (db.tables.laser_entries ?? []).filter((e) => e.session_id === r.id),
                        }
                      : r,
                  ),
                error: null,
              },
        ).then(resolve);
      return q;
    },
  }),
}));

const { getProcedureActionMetrics } = await import("@/lib/dashboard/practice-metrics");
const { NeedsAttentionSection, NeedsAttentionHeadingCount } = await import("@/app/(app)/dashboard/secondary-stack");

const STUDIO = "studio-a";
const COMPLETE = { date_of_birth: "1990-01-01", phone: "555-0100", email: "sample@example.test", address: "1 Sample Street" };
const client = (id: string, over: Row = {}): Row => ({ id, studio_id: STUDIO, name: `Sample ${id}`, preferred_name: null, ...COMPLETE, ...over });
const visit = (id: string, clientId: string, over: Row = {}): Row => ({
  id,
  studio_id: STUDIO,
  client_id: clientId,
  started_at: "2026-12-18T16:00:00Z",
  modality: "electrolysis",
  practitioner_id: "p-me",
  performed_by_practitioner_id: null,
  aftercare_and_risks_explained_at: "2026-12-18T17:00:00Z",
  record_status: "draft",
  deleted_at: null,
  ...over,
});
const area = (sessionId: string, over: Row = {}): Row => ({
  id: `b-${sessionId}`,
  studio_id: STUDIO,
  session_id: sessionId,
  sort_order: 1,
  primary_area: "Chin",
  side: null,
  block_name: null,
  probe_label: null,
  probe_lot_number: "L1",
  minutes_performed: 10,
  machine_frequency: null,
  deleted_at: null,
  ...over,
});

type Shown = { panel: string; text: string; count: string; links: Array<{ href: string; label: string }> };
async function dashboard(over: { practitionerId?: string | null; isOwner?: boolean; studioId?: string; timezone?: string; todayLocal?: string } = {}): Promise<Shown> {
  const studioId = over.studioId ?? STUDIO;
  const procedureActions = getProcedureActionMetrics(studioId);
  procedureActions.catch(() => {});
  const props = {
    isOwner: over.isOwner ?? false,
    todayLocal: over.todayLocal ?? "2026-12-22",
    studioId,
    studioTimezone: over.timezone ?? "America/Toronto",
    unpaidAll: false,
    unpaidHrefs: { all: "?unpaid=all", recent: "?" },
    practitionerId: over.practitionerId ?? null,
    attentionSources: Promise.resolve([[], 1, null, []]),
    staffManaged: Promise.resolve(false),
    procedureActions,
    upcomingVisitClients: Promise.resolve(new Set<string>()),
    followUpAssistant: Promise.resolve({ items: [], hasItems: false, totalFound: 0 }),
    expiringSupplies: Promise.resolve([]),
  } as never;
  const panel = renderToStaticMarkup((await NeedsAttentionSection(props)) as never);
  const counted = (NeedsAttentionHeadingCount(props) as unknown as { props: { children: { type: (p: unknown) => Promise<unknown>; props: unknown } } }).props.children;
  const count = renderToStaticMarkup((await counted.type(counted.props)) as never).replace(/<[^>]*>/g, "");
  return {
    panel,
    text: panel.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "),
    count,
    links: [...panel.matchAll(/<a href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((m) => ({ href: m[1].replaceAll("&amp;", "&"), label: m[2].replace(/<[^>]*>/g, "").trim() })),
  };
}

beforeEach(() => {
  db.tables = { practitioners: [{ id: "p-me", studio_id: STUDIO, display_name: "Pat Sample", email: "pat@example.test", active: true }] };
  db.fails = "";
  db.studiosAsked = [];
});

describe("Needs attention names what is missing (the reported case)", () => {
  it("a client without a date of birth and address: says so, and the button opens the profile at the first missing field", async () => {
    db.tables.clients = [client("c1", { date_of_birth: null, address: null })];
    db.tables.sessions = [visit("s1", "c1")];
    db.tables.session_blocks = [area("s1")];
    const { text, links } = await dashboard();
    expect(text).not.toMatch(/details missing/i);
    expect(text).toContain("Missing date of birth and address.");
    expect(links).toContainEqual({ href: "/clients/c1/edit?focus=date_of_birth", label: "Complete client details" });
  });
});
