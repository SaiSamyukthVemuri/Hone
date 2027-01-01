import { beforeEach, describe, expect, it, vi } from "vitest";
import { isMissingColumnError } from "@/lib/db/missing-column";
import { utcInstantFromLocal } from "@/lib/booking/tz";
import { loadCalendarAppointments } from "@/app/(app)/calendar/load-calendar-appointments";
import { getBoundaryCrossingAppointments } from "@/lib/calendar/boundary-appointments";

type CalendarRow = { id: string; starts_at: string; ends_at: string; studio_id: string; practitioner: unknown; client: unknown; service: unknown };
type GreaterThan = { id?: string; ends_at?: string };
const calendar = vi.hoisted(() => ({
  rows: [] as CalendarRow[], cap: 1000, noCount: false, counted: [] as boolean[],
  missingColor: false, missingPreferred: false, failFrom: Infinity,
  onRead: null as null | ((page: number) => void), ignoreCursor: false,
  requests: [] as Array<{ from: number; studio: unknown; orders: string[]; start: string; end: string; columns: string; gt: GreaterThan; boundary?: string }>,
}));
function utcMicros(iso: string) {
  return iso.replace(/\.(\d+)Z$/, (_, digits: string) => "." + digits.padEnd(6, "0") + "Z");
}
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { throw new Error("privileged client must not be used"); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: () => {
  let studio: unknown; let start = ""; let end = ""; let from = 0; let to = Infinity; let columns = ""; let wantsCount = false;
  const orders: string[] = [];
  const gt: GreaterThan = {};
  let boundary: string | undefined;
  const run = () => {
    const page = calendar.requests.length;
    calendar.onRead?.(page);
    calendar.requests.push({ from, studio, orders: [...orders], start, end, columns, gt, boundary });
    if (calendar.missingPreferred && columns.includes("preferred_name")) return { data: null, error: { code: "42703", message: "column clients.preferred_name does not exist" } };
    if (calendar.missingColor && columns.includes("calendar_color")) return { data: null, error: { code: "42703", message: "column services.calendar_color does not exist" } };
    if (page >= calendar.failFrom) return { data: null, error: { code: "08006", message: "synthetic private appointment diagnostic" } };
    const rows = calendar.rows.filter((r) => r.studio_id === studio && utcMicros(r.starts_at) >= utcMicros(start) && utcMicros(r.starts_at) < utcMicros(end)
      && (!boundary || utcMicros(r.starts_at) >= utcMicros(boundary) || utcMicros(r.ends_at) > utcMicros(boundary))
      && (gt.ends_at === undefined || utcMicros(r.ends_at) > utcMicros(gt.ends_at))
      && (calendar.ignoreCursor || gt.id === undefined || r.id > gt.id));
    rows.sort((a, b) => {
      for (const key of orders) { const x = a[key as "id" | "starts_at"]; const y = b[key as "id" | "starts_at"]; if (x !== y) return x < y ? -1 : 1; }
      return 0;
    });
    calendar.counted.push(wantsCount);
    const count = wantsCount && !calendar.noCount ? rows.length : null;
    return { data: rows.slice(from, Math.min(to + 1, from + calendar.cap)).map((row) => ({ ...row })), error: null, count };
  };
  const query: Record<string, unknown> = {
    select: (value: string, opts?: { count?: string }) => { columns = value; wantsCount = opts?.count === "exact"; return query; },
    eq: (key: string, value: unknown) => { if (key === "studio_id") studio = value; return query; },
    gte: (key: string, value: string) => { if (key === "starts_at") start = value; return query; },
    lt: (key: string, value: string) => { if (key === "starts_at") end = value; return query; },
    gt: (key: keyof GreaterThan, value: string) => { gt[key] = value; return query; },
    or: (filter: string) => {
      const match = /^starts_at\.gte\.(.+),ends_at\.gt\.\1$/.exec(filter);
      if (!match) throw new Error("Unexpected calendar filter");
      boundary = match[1];
      return query;
    },
    order: (key: string) => { orders.push(key); return query; },
    range: (a: number, b: number) => { from = a; to = b; return query; },
    then: (resolve: (value: ReturnType<typeof run>) => unknown) => Promise.resolve(run()).then(resolve),
  };
  return query;
} }) }));
import { getAppointmentsForRange } from "@/lib/booking/queries";

beforeEach(() => {
  calendar.rows = []; calendar.cap = 1000; calendar.noCount = false; calendar.counted = [];
  calendar.missingColor = false; calendar.missingPreferred = false; calendar.failFrom = Infinity;
  calendar.requests = []; calendar.onRead = null; calendar.ignoreCursor = false;
});

const START = "2026-10-20T00:00:00.000Z";
const END = "2026-10-21T00:00:00.000Z";
function appointment(id: string): CalendarRow {
  return {
    id, starts_at: START, ends_at: END, studio_id: "A",
    practitioner: [{ id: "P", color: "blue" }],
    client: [{ id: "C", name: "Synthetic" }],
    service: [{ id: "S", name: "Service", modality: "electrolysis" }],
  };
}
function seedAppointments(n: number) {
  calendar.rows = Array.from({ length: n }, (_, i) => appointment(String(i).padStart(5, "0"))).reverse();
  calendar.rows.push({ ...calendar.rows[0], id: "foreign", studio_id: "B" }, { ...calendar.rows[0], id: "exclusive-end", starts_at: END });
}

describe("HON-109 shared grid and sidebar appointment read", () => {
  const start = new Date(START);
  const end = new Date(END);
  const lookback = "2026-10-19T00:00:00.000Z";
  const overnight = { ...appointment("overnight"), starts_at: lookback, ends_at: "2026-10-20T00:15:00.000Z" };

  it("matches both prior reads in one request, excluding non-crossing visits before paging", async () => {
    seedAppointments(30);
    calendar.rows.push(
      ...Array.from({ length: 1200 }, (_, i) => ({ ...overnight, id: `ended-${i}`, ends_at: START })),
      overnight,
      { ...overnight, id: "foreign-night", studio_id: "B" },
      { ...overnight, id: "outside", starts_at: "2026-10-18T23:59:59.999Z" },
      { ...overnight, id: "sub-ms", ends_at: "2026-10-20T00:00:00.000500Z" },
      { ...appointment("at-start"), ends_at: START },
      { ...appointment("last"), starts_at: "2026-10-20T23:59:59.999999Z" },
    );
    const [appointments, boundaryCrossers] = await Promise.all([
      getAppointmentsForRange("A", START, END),
      getBoundaryCrossingAppointments("A", start),
    ]);
    expect(calendar.requests).toHaveLength(2);
    calendar.requests = [];
    const result = await loadCalendarAppointments("A", start, end);
    expect(result).toEqual({ appointments, boundaryCrossers });
    expect(result.appointments).toHaveLength(32);
    expect(result.boundaryCrossers.map(row => row.id)).toEqual(["overnight"]);
    expect(calendar.requests).toMatchObject([{ studio: "A", start: lookback, boundary: START, end: END }]);
  });

  it("keeps overnight visits out of an otherwise empty grid", async () => {
    calendar.rows = [overnight];
    const result = await loadCalendarAppointments("A", start, end);
    expect(result.appointments).toEqual([]);
    expect(result.boundaryCrossers.map(row => row.id)).toEqual(["overnight"]);
  });

  it("preserves cursor, tenant and bounds across retries and orders rows after all pages", async () => {
    seedAppointments(1305);
    calendar.rows.find(row => row.id === "00000")!.starts_at = "2026-10-20T10:00:00.000Z";
    calendar.rows.push(overnight);
    calendar.onRead = page => {
      if (page === 1) {
        calendar.missingPreferred = true;
        calendar.missingColor = true;
      }
    };
    const result = await loadCalendarAppointments("A", start, end);
    expect(result.appointments.map(row => row.id)).toEqual([
      ...Array.from({ length: 1304 }, (_, i) => String(i + 1).padStart(5, "0")), "00000",
    ]);
    expect(result.boundaryCrossers.map(row => row.id)).toEqual(["overnight"]);
    expect(calendar.requests.every(q => q.studio === "A" && q.start === lookback && q.boundary === START && q.end === END)).toBe(true);
    expect(calendar.requests.map(q => q.gt.id)).toEqual([undefined, "00999", "00999", "00999", "overnight"]);
  });

  it("rejects a partial grid and sidebar without leaking a later page diagnostic", async () => {
    calendar.rows = [appointment("first"), overnight];
    calendar.cap = 1;
    calendar.failFrom = 1;
    await expect(loadCalendarAppointments("A", start, end)).rejects.toThrow(/^Failed to load appointments$/);
  });
});

describe("calendar and dashboard boundary lookback", () => {
  it("reads just one page when only one appointment crosses out of more than 1,000", async () => {
    seedAppointments(1305);
    calendar.rows.push({ ...appointment("overnight"), ends_at: "2026-10-21T00:15:00.000Z" });
    const rows = await getBoundaryCrossingAppointments("A", new Date(END));
    expect(rows.map(r => r.id)).toEqual(["overnight"]);
    expect(calendar.requests).toHaveLength(1);
  });

  it("filters before paging and still rejects a PostgreSQL crossing shorter than one JS millisecond", async () => {
    const crossing = { ...appointment("e"), ends_at: "2026-10-21T00:00:00.001Z" };
    calendar.rows = [
      { ...crossing, id: "a", starts_at: "2026-10-19T23:59:59.999Z" },
      { ...crossing, id: "b", ends_at: "2026-10-20T23:59:59.999Z" },
      { ...crossing, id: "c", ends_at: END },
      { ...crossing, id: "d", ends_at: "2026-10-21T00:00:00.000500Z" },
      crossing,
      { ...crossing, id: "f", starts_at: END },
      { ...crossing, id: "g", studio_id: "B" },
    ];
    calendar.cap = 1;
    const rows = await getBoundaryCrossingAppointments("A", new Date(END));
    expect(rows.map(r => r.id)).toEqual(["e"]);
    expect(calendar.requests.map(q => q.gt)).toEqual([
      { ends_at: END }, { ends_at: END, id: "d" }, { ends_at: END, id: "e" },
    ]);
  });

  it("keeps the end bound and ID cursor through both missing-column retries", async () => {
    seedAppointments(3);
    for (const row of calendar.rows) row.ends_at = "2026-10-21T00:15:00.000Z";
    calendar.cap = 2;
    calendar.onRead = page => {
      if (page === 1) {
        calendar.missingPreferred = true;
        calendar.missingColor = true;
      }
    };
    const rows = await getBoundaryCrossingAppointments("A", new Date(END));
    expect(rows.map(r => r.id)).toEqual(["00000", "00001", "00002"]);
    const secondPage = { ends_at: END, id: "00001" };
    expect(calendar.requests.map(q => q.gt)).toEqual([
      { ends_at: END }, secondPage, secondPage, secondPage, { ends_at: END, id: "00002" },
    ]);
    expect(calendar.counted).toEqual([true, false, false]);
  });

  it.each([
    ["2026-03-09", "2026-03-08T04:00:00.000Z", "2026-03-09T04:00:00.000Z"],
    ["2026-11-02", "2026-11-01T05:00:00.000Z", "2026-11-02T05:00:00.000Z"],
  ])("looks back 24 elapsed hours across the Toronto clock change before %s", async (day, start, end) => {
    await getBoundaryCrossingAppointments("A", utcInstantFromLocal(day, "00:00", "America/Toronto"));
    expect(calendar.requests).toMatchObject([{ studio: "A", start, end, gt: { ends_at: end } }]);
  });
});

describe("SCH-005 calendar range completeness", () => {
  it("includes all appointments past the API ceiling, preserving studio, range and deterministic ties", async () => {
    seedAppointments(1305);
    const rows = await getAppointmentsForRange("A", START, END);
    expect(rows).toHaveLength(1305);
    expect(rows.map((r) => r.id)).toEqual(Array.from({ length: 1305 }, (_, i) => String(i).padStart(5, "0")));
    expect(calendar.requests.every((q) => q.studio === "A" && q.orders.includes("id"))).toBe(true);
    expect(rows[0].practitioner).toEqual({ id: "P", color: "blue" });
    expect(rows[0].client).toEqual({ id: "C", name: "Synthetic" });
  });
  it("continues paging even when the server returns fewer rows than requested", async () => {
    seedAppointments(23); calendar.cap = 7;
    expect(await getAppointmentsForRange("A", START, END)).toHaveLength(23);
  });
  it("a range that fits in one page costs one request: the first page's exact count ends the read", async () => {
    seedAppointments(40);
    expect(await getAppointmentsForRange("A", START, END)).toHaveLength(40);
    expect(calendar.requests).toHaveLength(1);
    expect(calendar.requests[0].gt).toEqual({});
    expect(calendar.counted).toEqual([true]);
  });
  it("without a count it still pages until a page comes back empty", async () => {
    seedAppointments(40); calendar.noCount = true;
    expect(await getAppointmentsForRange("A", START, END)).toHaveLength(40);
    expect(calendar.requests).toHaveLength(2);
  });
  it("a short page below the count keeps paging (a lower server row cap never truncates)", async () => {
    seedAppointments(23); calendar.cap = 7;
    expect(await getAppointmentsForRange("A", START, END)).toHaveLength(23);
    expect(calendar.requests).toHaveLength(5);
    expect(calendar.counted).toEqual([true, false, false, false, false]);
  });
  it("a row inserted between pages of a multi-page range is still returned", async () => {
    seedAppointments(2000);
    calendar.onRead = (page) => {
      if (page === 1) calendar.rows.push({ ...calendar.rows[0], id: "01500x" });
    };
    const rows = await getAppointmentsForRange("A", START, END);
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining(["01500x", "01999"]));
    expect(rows).toHaveLength(2001);
  });
  it("retains pre-0153 color fallback across every page", async () => {
    seedAppointments(1305); calendar.missingColor = true;
    const rows = await getAppointmentsForRange("A", START, END);
    expect(rows).toHaveLength(1305);
    expect(rows.every((r) => r.service?.calendar_color === null)).toBe(true);
  });
  it("refuses partial ranges and private diagnostics if a later page fails", async () => {
    seedAppointments(1305); calendar.failFrom = 1;
    const result = await getAppointmentsForRange("A", START, END).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toBe("Failed to load appointments");
  });
});

// Migration-order safety: the missing-column detector is column-scoped so the
// calendar read + settings write fall back ONLY when calendar_color is genuinely
// absent (app deployed before 0153), and NEVER swallow unrelated DB errors.
describe("isMissingColumnError — column-scoped, migration-order safe", () => {
  it("detects a missing SELECT column (42703) that names the column", () => {
    expect(isMissingColumnError({ code: "42703", message: 'column services.calendar_color does not exist' }, "calendar_color")).toBe(true);
  });
  it("detects a missing INSERT/UPDATE column (PGRST204 schema cache) that names the column", () => {
    expect(isMissingColumnError({ code: "PGRST204", message: "Could not find the 'calendar_color' column of 'services' in the schema cache" }, "calendar_color")).toBe(true);
  });
  it("does NOT match a different column's undefined-column error", () => {
    expect(isMissingColumnError({ code: "42703", message: 'column services.price_cents does not exist' }, "calendar_color")).toBe(false);
  });
  it("does NOT match unrelated DB errors (permission, connection, constraint)", () => {
    for (const e of [
      { code: "42501", message: "permission denied for table services" },
      { code: "23505", message: "duplicate key value violates unique constraint" },
      { code: "08006", message: "connection failure" },
      { code: "23514", message: "new row violates check constraint services_calendar_color_allowed" },
      null,
      undefined,
    ]) {
      expect(isMissingColumnError(e, "calendar_color")).toBe(false);
    }
  });
});


describe("SCH-005 moving appointments cannot shift an unread row behind an offset", () => {
  it.each(["move outside view", "delete", "move later"])("preserves unread appointments when a prior-page row changes: %s", async (change) => {
    seedAppointments(9); calendar.cap = 3;
    calendar.onRead = (page) => {
      if (page !== 1) return;
      const prior = calendar.rows.find((row) => row.id === "00000")!;
      if (change === "delete") calendar.rows = calendar.rows.filter((row) => row !== prior);
      else prior.starts_at = change === "move outside view" ? END : "2026-10-20T23:00:00Z";
    };
    const rows = await getAppointmentsForRange("A", START, END);
    // Captured rows are snapshots, not a whole-range transaction. A change to
    // an already-read row must not drop an untouched later appointment.
    expect(rows.map((row) => row.id).sort()).toEqual(Array.from({ length: 9 }, (_, i) => String(i).padStart(5, "0")));
    expect(calendar.requests.every((q) => q.studio === "A" && q.start === START && q.end === END
      && q.columns.includes("appointments_practitioner_same_studio_fk") && q.columns.includes("client:clients"))).toBe(true);
  });

  it("includes an unread appointment moved before the prior time boundary and sorts captured instants for display", async () => {
    seedAppointments(9); calendar.cap = 3;
    calendar.rows.filter((row) => row.studio_id === "A" && row.starts_at === START).forEach((row) => { row.starts_at = "2026-10-20T12:00:00Z"; });
    calendar.onRead = (page) => { if (page === 1) calendar.rows.find((row) => row.id === "00007")!.starts_at = "2026-10-20T01:00:00Z"; };
    const rows = await getAppointmentsForRange("A", START, END);
    expect(rows.map((row) => row.id)).toEqual(["00007", "00000", "00001", "00002", "00003", "00004", "00005", "00006", "00008"]);
  });

  it("retains chronological display ordering and stable id ties separately from traversal", async () => {
    seedAppointments(3); calendar.cap = 1;
    calendar.rows.find((row) => row.id === "00000")!.starts_at = "2026-10-20T15:00:00Z";
    for (const id of ["00001", "00002"]) calendar.rows.find((row) => row.id === id)!.starts_at = "2026-10-20T09:00:00Z";
    expect((await getAppointmentsForRange("A", START, END)).map((row) => row.id)).toEqual(["00001", "00002", "00000"]);
  });

  it("refuses a repeated server page rather than silently ending with a partial range", async () => {
    seedAppointments(9); calendar.cap = 3; calendar.ignoreCursor = true;
    await expect(getAppointmentsForRange("A", START, END)).rejects.toThrow("Failed to load appointments");
  });
});
