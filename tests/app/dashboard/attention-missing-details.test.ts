// @vitest-environment jsdom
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
const { withDisplayNamesOnDetailGaps } = await import("@/lib/dashboard/client-display-names");
const { createClient } = await import("@/lib/supabase/server");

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

const parsed = (html: string) => new DOMParser().parseFromString(html, "text/html").body;
const words = (node: Node): string => (node.nodeType === Node.TEXT_NODE ? node.textContent ?? "" : [...node.childNodes].map(words).join(" "));

type Shown = { panel: string; text: string; count: string; links: Array<{ href: string; label: string }> };
async function dashboard(over: { practitionerId?: string | null; isOwner?: boolean; studioId?: string; timezone?: string; todayLocal?: string } = {}): Promise<Shown> {
  const studioId = over.studioId ?? STUDIO;
  const procedureActions = getProcedureActionMetrics(studioId).then(async (a) => withDisplayNamesOnDetailGaps(await createClient(), studioId, a));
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
    disinfectantNotices: Promise.resolve({ status: "ok", alerts: [] }),
  } as never;
  const panel = renderToStaticMarkup((await NeedsAttentionSection(props)) as never);
  const counted = (NeedsAttentionHeadingCount(props) as unknown as { props: { children: { type: (p: unknown) => Promise<unknown>; props: unknown } } }).props.children;
  const count = parsed(renderToStaticMarkup((await counted.type(counted.props)) as never)).textContent ?? "";
  const shown = parsed(panel);
  return {
    panel,
    text: words(shown).replace(/\s+/g, " "),
    count,
    links: [...shown.querySelectorAll("a[href]")]
      .map((a) => ({ href: a.getAttribute("href") ?? "", label: (a.textContent ?? "").trim() }))
      .filter((l) => !/^\/clients\/[^/]+$/.test(l.href)),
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
    expect(text).not.toContain("Client or operator details missing");
    expect(text).toContain("Missing date of birth and address.");
    expect(links).toContainEqual({ href: "/clients/c1/edit?focus=date_of_birth", label: "Complete client details" });
  });
});

const one = (clientOver: Row = {}, visitOver: Row = {}, areas = true) => {
  db.tables.clients = [client("c1", clientOver)];
  db.tables.sessions = [visit("s1", "c1", visitOver)];
  db.tables.session_blocks = areas ? [area("s1")] : [];
};

describe("what is missing on the client's profile", () => {
  it.each([
    ["date_of_birth", "Missing date of birth."],
    ["phone", "Missing phone number."],
    ["email", "Missing email address."],
    ["address", "Missing address."],
  ])("only %s", async (field, words) => {
    one({ [field]: null });
    const { text, links, count } = await dashboard();
    expect(text).toContain(words);
    expect(links).toEqual([{ href: `/clients/c1/edit?focus=${field}`, label: "Complete client details" }]);
    expect(count).toContain("1 client, 1 item");
  });

  it("everything at once is one item, in the order of the form", async () => {
    one({ date_of_birth: null, phone: " ", email: "", address: null });
    const { text, count } = await dashboard();
    expect(text).toContain("Missing date of birth, phone number, email address and address.");
    expect(count).toContain("1 client, 1 item");
  });

  it("the same client over several visits is listed once", async () => {
    db.tables.clients = [client("c1", { phone: null })];
    db.tables.sessions = [1, 2, 3].map((n) => visit(`s${n}`, "c1", { started_at: `2026-12-1${n}T16:00:00Z` }));
    db.tables.session_blocks = [1, 2, 3].map((n) => area(`s${n}`));
    const { panel, count } = await dashboard();
    expect(panel.match(/Missing phone number\./g)).toHaveLength(1);
    expect(count).toContain("1 client, 1 item");
  });

  it("never shows, links or repeats a value that is stored", async () => {
    one({ address: null }, {}, false);
    const { panel } = await dashboard();
    for (const value of ["1990", "555-0100", "sample@example.test"]) expect(panel).not.toContain(value);
  });
});

describe("what is missing on one visit", () => {
  it("no treatment area: the date, and a button that opens the area", async () => {
    one({}, {}, false);
    const { text, links } = await dashboard();
    expect(text).toContain("Treatment area missing from December 18 visit.");
    expect(links).toEqual([{ href: "/clients/c1/sessions/s1?focus=treatment_area", label: "Add treatment area" }]);
  });

  it("no practitioner stored", async () => {
    one({}, { practitioner_id: null });
    const { text, links } = await dashboard();
    expect(text).toContain("Missing practitioner for December 18 visit.");
    expect(links).toEqual([{ href: "/clients/c1/sessions/s1?focus=practitioner", label: "Complete treatment record" }]);
  });

  it("both on one visit are one item", async () => {
    one({}, { practitioner_id: null }, false);
    const { text, count } = await dashboard();
    expect(text).toContain("Missing practitioner and treatment area for December 18 visit.");
    expect(count).toContain("1 client, 1 item");
  });

  it("a visit gap and a profile gap are two items, each with its own place to correct", async () => {
    one({ address: null }, {}, false);
    const { links, count } = await dashboard();
    expect(links.map((l) => l.href).sort()).toEqual(["/clients/c1/edit?focus=address", "/clients/c1/sessions/s1?focus=treatment_area"]);
    expect(count).toContain("1 client, 2 items");
  });

  it("the date is the studio's day, on both sides of midnight", async () => {
    one({}, { started_at: "2026-12-19T03:30:00Z" }, false);
    expect((await dashboard({ timezone: "America/Toronto" })).text).toContain("from December 18 visit.");
    expect((await dashboard({ timezone: "Europe/London" })).text).toContain("from December 19 visit.");
  });

  it("a visit of another year says the year", async () => {
    one({}, { started_at: "2025-12-18T16:00:00Z" }, false);
    expect((await dashboard()).text).toContain("from December 18, 2025 visit.");
  });

  it("an archived record opens without an editing field, and says why", async () => {
    one({}, { record_status: "finalized" }, false);
    const { text, links } = await dashboard();
    expect(text).toContain("Treatment area missing from December 18 visit.");
    expect(text).toContain("This is an archived record, so it cannot be changed.");
    expect(links).toEqual([{ href: "/clients/c1/sessions/s1", label: "Open visit" }]);
  });

  it("a laser visit has its area in the laser entry", async () => {
    one({}, { modality: "laser" }, false);
    db.tables.laser_entries = [{ session_id: "s1", deleted_at: null }];
    expect((await dashboard()).links).toEqual([]);
    db.tables.laser_entries = [{ session_id: "s1", deleted_at: "2026-12-18T18:00:00Z" }];
    expect((await dashboard()).text).toContain("Treatment area missing from December 18 visit.");
  });
});

describe("information that could not be read is not called missing", () => {
  it("a practitioner who left the studio is still named on the visit", async () => {
    one({}, { practitioner_id: "p-left" });
    db.tables.practitioners.push({ id: "p-left", studio_id: STUDIO, display_name: "Sam Example", email: "left@example.test", active: false });
    expect((await dashboard()).links).toEqual([]);
  });

  it("a stored practitioner whose name cannot be read", async () => {
    one({}, { practitioner_id: "p-unreadable" });
    const { text, links } = await dashboard();
    expect(text).not.toContain("Missing");
    expect(text).toContain("Could not check the practitioner for December 18 visit.");
    expect(links).toEqual([{ href: "/clients/c1/sessions/s1", label: "Open visit" }]);
  });

  it("a client row that cannot be read", async () => {
    one();
    db.tables.clients = [];
    const { text, links } = await dashboard();
    expect(text).not.toContain("Missing");
    expect(text).toContain("Could not check client details for December 18 visit.");
    expect(links).toEqual([{ href: "/clients/c1/sessions/s1", label: "Open visit" }]);
  });

  it.each(["sessions", "session_blocks", "practitioners"])("a failed read of %s says the check did not run", async (table) => {
    one({ phone: null }, {}, false);
    db.fails = table;
    const { text, links } = await dashboard();
    expect(text).toContain("Could not check record details");
    expect(text).not.toMatch(/Missing |missing from/);
    expect(links).toEqual([]);
  });
});

describe("who sees it, and when it goes away", () => {
  it("the item goes away once the field is filled in", async () => {
    one({ date_of_birth: null }, {}, false);
    expect((await dashboard()).count).toContain("1 client, 2 items");
    db.tables.clients[0].date_of_birth = "1990-01-01";
    expect((await dashboard()).links.map((l) => l.label)).toEqual(["Add treatment area"]);
    db.tables.session_blocks = [area("s1")];
    expect((await dashboard()).links).toEqual([]);
  });

  it("an owner and a practitioner get the same item", async () => {
    one({ email: null });
    const owner = await dashboard({ isOwner: true });
    const practitioner = await dashboard({ isOwner: false });
    expect(owner.links).toEqual([{ href: "/clients/c1/edit?focus=email", label: "Complete client details" }]);
    expect(practitioner.links).toEqual(owner.links);
  });

  it("Mine lists a shared client once, from the viewer's own visits", async () => {
    db.tables.clients = [client("c1", { phone: null }), client("c2", { phone: null })];
    db.tables.sessions = [visit("s1", "c1"), visit("s2", "c1", { practitioner_id: "p-other" }), visit("s3", "c2", { practitioner_id: "p-other" })];
    db.tables.practitioners.push({ id: "p-other", studio_id: STUDIO, display_name: "Alex Sample", email: "alex@example.test", active: true });
    db.tables.session_blocks = ["s1", "s2", "s3"].map((s) => area(s));
    const mine = await dashboard({ practitionerId: "p-me" });
    expect(mine.links.map((l) => l.href)).toEqual(["/clients/c1/edit?focus=phone"]);
    expect((await dashboard()).count).toContain("2 clients, 2 items");
  });

  it("another studio's visits are never asked for or shown", async () => {
    one();
    db.tables.clients.push(client("c9", { studio_id: "studio-b", phone: null }));
    db.tables.sessions.push(visit("s9", "c9", { studio_id: "studio-b" }));
    const { panel, links } = await dashboard();
    expect(links).toEqual([]);
    expect(panel).not.toContain("c9");
    expect(new Set(db.studiosAsked)).toEqual(new Set([STUDIO]));
  });
});
