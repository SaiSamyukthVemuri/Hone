import { describe, expect, it } from "vitest";
import {
  getOwnerCapacityBriefing,
  type OwnerCapacityBriefing,
} from "@/lib/dashboard/owner-capacity";
import {
  isActiveBooking,
  known,
  summarizeBookingDepth,
  summarizeFutureTreatment,
  unknown,
  type BookingDepth,
  type BriefingAppointment,
  type Fact,
} from "@/lib/dashboard/owner-capacity-model";
import type { Studio } from "@/lib/types/database";
import type { SupabaseClient } from "@supabase/supabase-js";
const appt = (over: Partial<BriefingAppointment> = {}): BriefingAppointment => ({
  id: "a1",
  clientId: "c1",
  startsAt: "2026-09-01T14:00:00.000Z",
  endsAt: "2026-09-01T15:00:00.000Z",
  status: "confirmed",
  serviceClass: "treatment",
  ...over,
});
describe("isActiveBooking", () => {
  it("counts only the statuses the studio is actually committed to", () => {
    expect(isActiveBooking({ status: "confirmed" })).toBe(true);
    expect(isActiveBooking({ status: "completed" })).toBe(true);
    expect(isActiveBooking({ status: "cancelled" })).toBe(false);
    expect(isActiveBooking({ status: "no_show" })).toBe(false);
  });
});
describe("summarizeFutureTreatment", () => {
  it("counts treatment per client and sums real treatment minutes", () => {
    const r = summarizeFutureTreatment([
      appt({ id: "a1", clientId: "c1" }),
      appt({
        id: "a2",
        clientId: "c1",
        startsAt: "2026-09-08T14:00:00.000Z",
        endsAt: "2026-09-08T14:30:00.000Z",
      }),
      appt({ id: "a3", clientId: "c2" }),
    ]);
    expect(r.countByClient.get("c1")).toBe(2);
    expect(r.countByClient.get("c2")).toBe(1);
    expect(r.minutes).toBe(150);
  });
  it.each<{ name: string; over: Partial<BriefingAppointment> }>([
    {
      name: "a consultation — a conversation booked is not treatment booked",
      over: { serviceClass: "consultation" },
    },
    { name: "a cancelled appointment", over: { status: "cancelled" } },
  ])("excludes $name", ({ over }) => {
    const r = summarizeFutureTreatment([appt({ id: "a1", clientId: "c1", ...over })]);
    expect(r.countByClient.has("c1")).toBe(false);
    expect(r.minutes).toBe(0);
  });
  it("ignores an appointment whose span is not a positive number", () => {
    const r = summarizeFutureTreatment([
      appt({ id: "a1", clientId: "c1", endsAt: "not-a-date" }),
      appt({
        id: "a2",
        clientId: "c2",
        startsAt: "2026-09-01T15:00:00.000Z",
        endsAt: "2026-09-01T14:00:00.000Z",
      }),
    ]);
    expect(r.countByClient.get("c1")).toBe(1);
    expect(r.countByClient.get("c2")).toBe(1);
    expect(r.minutes).toBe(0);
  });
});
describe("summarizeBookingDepth", () => {
  it("bands the active clients cumulatively", () => {
    const depth = summarizeBookingDepth(
      new Set(["c1", "c2", "c3", "c4"]),
      new Map([
        ["c1", 3],
        ["c2", 2],
        ["c3", 1],
      ]),
    );
    expect(depth).toEqual({ zero: 1, oneOrMore: 3, twoOrMore: 2, threeOrMore: 1 });
  });
  it("counts an active client with no future treatment in `zero`", () => {
    expect(summarizeBookingDepth(new Set(["c1"]), new Map()).zero).toBe(1);
  });
  it("ignores booked clients who are not in the active treatment set", () => {
    const depth = summarizeBookingDepth(new Set(["c1"]), new Map([["stranger", 5]]));
    expect(depth).toEqual({ zero: 1, oneOrMore: 0, twoOrMore: 0, threeOrMore: 0 });
  });
});
describe("Fact", () => {
  it("carries a value, or a reason and no value", () => {
    expect(known(3)).toEqual({ known: true, value: 3 });
    expect(unknown<number>("because")).toEqual({ known: false, reason: "because" });
  });
});
const STUDIO = { id: "s1", timezone: "America/Toronto" } as unknown as Studio;
type StubBooking = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: string;
  service: { modality: string | null; name: string } | null;
};
type StubClient = {
  id: string;
  name?: string;
  plans: number;
  planCountEmbed?: unknown;
  bookings: StubBooking[];
  trueBookingCount?: number;
  noBookingCount?: boolean;
};
const booking = (over: Partial<StubBooking> = {}): StubBooking => ({
  id: "b1",
  starts_at: "2026-09-01T14:00:00.000Z",
  ends_at: "2026-09-01T15:00:00.000Z",
  status: "confirmed",
  service: { modality: "laser", name: "Session" },
  ...over,
});
type Stub = {
  clients: StubClient[];
  count?: number | null;
  error?: { code: string };
};
function stubClient(stub: Stub): {
  client: SupabaseClient;
  calls: { table: string; range: [number, number] }[];
} {
  const calls: { table: string; range: [number, number] }[] = [];
  const from = (table: string) => {
    let lo = 0;
    let hi = Number.MAX_SAFE_INTEGER;
    const result = () => {
      if (stub.error) return { data: null, error: stub.error, count: null };
      calls.push({ table, range: [lo, hi] });
      const rows = stub.clients.slice(lo, hi + 1).map((c) => ({
        id: c.id,
        name: c.name ?? c.id,
        plan_count:
          c.planCountEmbed !== undefined ? c.planCountEmbed : [{ count: c.plans }],
        bookings: c.bookings,
        booking_count: c.noBookingCount
          ? []
          : [{ count: c.trueBookingCount ?? c.bookings.length }],
      }));
      return {
        data: rows,
        error: null,
        count: stub.count === undefined ? stub.clients.length : stub.count,
      };
    };
    const builder: Record<string | symbol, unknown> = {};
    const proxy: unknown = new Proxy(builder, {
      get: (_t, prop) => {
        if (prop === "then") {
          return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
            Promise.resolve(result()).then(res, rej);
        }
        if (prop === "range") {
          return (a: number, b: number) => {
            lo = a;
            hi = b;
            return proxy;
          };
        }
        return () => proxy;
      },
    });
    return proxy;
  };
  return { client: { from } as unknown as SupabaseClient, calls };
}
const manyClients = (n: number): StubClient[] =>
  Array.from({ length: n }, (_, i) => ({ id: `c${i}`, plans: 0, bookings: [] }));
const brief = async (clients: StubClient[], extra: Omit<Stub, "clients"> = {}) => {
  const { client, calls } = stubClient({ clients, ...extra });
  return { b: await getOwnerCapacityBriefing(STUDIO, client), calls };
};
const yes = <T>(value: T) => ({ known: true, value });
const depth = (zero: number, oneOrMore: number, twoOrMore: number, threeOrMore: number) =>
  yes<BookingDepth>({ zero, oneOrMore, twoOrMore, threeOrMore });
const facts = (b: OwnerCapacityBriefing) => ({
  totalRecords: b.clients.totalRecords,
  activeTreatment: b.clients.activeTreatment,
  withoutFutureBooking: b.clients.activeTreatmentWithoutFutureBooking,
  depth: b.depth,
  minutes: b.futureTreatmentMinutes,
  worklist: b.rebookingWorklist,
});
const expectUnknown = (
  b: OwnerCapacityBriefing,
  ...names: (keyof ReturnType<typeof facts>)[]
) => {
  for (const name of names) expect(facts(b)[name].known, name).toBe(false);
};
const reasonOf = <T>(fact: Fact<T>) => {
  if (fact.known) throw new Error("unreachable");
  return fact.reason;
};
const listOf = (b: OwnerCapacityBriefing) => {
  if (!b.rebookingWorklist.known) throw new Error("expected a known worklist");
  return b.rebookingWorklist.value;
};
const consultation = booking({ service: { modality: "consultation", name: "Consult" } });
describe("getOwnerCapacityBriefing — one statement, one snapshot", () => {
  it("FAILS CLOSED when the read errors, rather than reporting an idle studio", async () => {
    await expect(brief([], { error: { code: "57014" } })).rejects.toThrow(
      /owner_capacity_read_failed:capacity_snapshot:57014/,
    );
  });
  it("issues EXACTLY ONE statement, against the client root, worklist included", async () => {
    const { b, calls } = await brief([{ id: "c0", name: "Quiet Quinn", plans: 1, bookings: [] }]);
    expect(listOf(b)).toHaveLength(1);
    expect(calls).toEqual([{ table: "clients", range: [0, 999] }]);
  });
  it("keeps the exact TOTAL but refuses every id-dependent figure past the root ceiling", async () => {
    const { b } = await brief(manyClients(1000), { count: 1050 });
    expect(b.clients.totalRecords).toEqual(yes(1050));
    expectUnknown(b, "activeTreatment", "withoutFutureBooking", "depth", "minutes", "worklist");
  });
  it("a root rowset that exactly fills one response IS complete, so the ceiling is not a false alarm", async () => {
    const rows = manyClients(1000);
    rows[999] = { id: "c999", plans: 1, bookings: [] };
    const { b } = await brief(rows, { count: 1000 });
    expect(b.clients.totalRecords).toEqual(yes(1000));
    expect(b.clients.activeTreatment).toEqual(yes(1));
    expect(b.clients.activeTreatmentWithoutFutureBooking).toEqual(yes(1));
  });
  it("goes UNKNOWN, never zero, when PostgREST reports no root count at all", async () => {
    const { b } = await brief([{ id: "c0", plans: 1, bookings: [] }], { count: null });
    expectUnknown(b, "totalRecords", "activeTreatment", "depth");
  });
  it("detects a CLIPPED embedded rowset, which the response itself does not report", async () => {
    const { b } = await brief([
      { id: "c0", name: "Ann", plans: 1, bookings: [booking()], trueBookingCount: 1100 },
    ]);
    expectUnknown(b, "minutes", "depth", "withoutFutureBooking", "worklist");
    expect(reasonOf(b.futureTreatmentMinutes)).toMatch(/more future appointments/i);
    expect(b.clients.totalRecords).toEqual(yes(1));
    expect(b.clients.activeTreatment).toEqual(yes(1));
  });
  it("treats a MISSING embedded count as unestablished, not as agreement", async () => {
    const { b } = await brief([
      { id: "c0", plans: 1, bookings: [booking()], noBookingCount: true },
    ]);
    expectUnknown(b, "minutes", "depth");
  });
  it("a clipped rowset OUTSIDE the active population spares booking depth", async () => {
    const { b } = await brief([
      { id: "c0", plans: 1, bookings: [] },
      { id: "stranger", plans: 0, bookings: [booking()], trueBookingCount: 1100 },
    ]);
    expectUnknown(b, "minutes");
    expect(b.depth).toEqual(depth(1, 0, 0, 0));
  });
  it.each<{ name: string; clients: StubClient[] }>([
    { name: "a studio with no treatment plans", clients: manyClients(5) },
    {
      name: "a studio whose EVERY open plan belongs to an archived client",
      clients: [{ id: "c0", plans: 0, bookings: [] }],
    },
  ])("$name reports UNKNOWN active clients, not zero", async ({ clients }) => {
    const { b } = await brief(clients);
    expect(b.clients.totalRecords).toEqual(yes(clients.length));
    expectUnknown(b, "activeTreatment", "withoutFutureBooking", "depth");
    expect(reasonOf(b.clients.activeTreatment)).toMatch(/It is not zero/);
  });
  it("zero to rebook yields an EMPTY list, not an absent one", async () => {
    const { b } = await brief([{ id: "c0", name: "Booked Bea", plans: 1, bookings: [booking()] }]);
    expect(b.clients.activeTreatmentWithoutFutureBooking).toEqual(yes(0));
    expect(listOf(b)).toEqual([]);
  });
  it("one to rebook yields that exact client, with the id the link needs", async () => {
    const { b } = await brief([{ id: "c-quiet", name: "Quiet Quinn", plans: 1, bookings: [] }]);
    expect(listOf(b)).toEqual([{ clientId: "c-quiet", name: "Quiet Quinn" }]);
    expect(b.clients.activeTreatmentWithoutFutureBooking).toEqual(yes(1));
  });
  it("several to rebook yields exactly those members and no extras", async () => {
    const { b } = await brief([
      { id: "c1", name: "Zara", plans: 1, bookings: [] },
      { id: "c2", name: "Booked Bea", plans: 1, bookings: [booking()] },
      { id: "c3", name: "Amara", plans: 1, bookings: [] },
      { id: "c4", name: "No Plan Nell", plans: 0, bookings: [] },
    ]);
    expect(listOf(b)).toEqual([
      { clientId: "c3", name: "Amara" },
      { clientId: "c1", name: "Zara" },
    ]);
    expect(listOf(b).map((c) => c.clientId)).not.toContain("c2");
    expect(listOf(b).map((c) => c.clientId)).not.toContain("c4");
  });
  it("a booked CONSULTATION is not treatment booked: the client stays on the rebooking list", async () => {
    const { b } = await brief([
      { id: "c-consult", name: "Consult Cara", plans: 1, bookings: [consultation] },
    ]);
    expect(listOf(b)).toEqual([{ clientId: "c-consult", name: "Consult Cara" }]);
    expect(b.clients.activeTreatmentWithoutFutureBooking).toEqual(yes(1));
    expect(b.futureTreatmentMinutes).toEqual(yes(0));
  });
  it("the count and the list are two representations of ONE set", async () => {
    const { b } = await brief([
      { id: "a", name: "Ann", plans: 1, bookings: [] },
      { id: "b", name: "Ben", plans: 1, bookings: [] },
      { id: "c", name: "Cal", plans: 1, bookings: [booking()] },
    ]);
    if (!b.clients.activeTreatmentWithoutFutureBooking.known) throw new Error("unreachable");
    if (!b.depth.known) throw new Error("unreachable");
    expect(b.clients.activeTreatmentWithoutFutureBooking.value).toBe(listOf(b).length);
    expect(b.depth.value.zero).toBe(listOf(b).length);
  });
  it("one client's MISSING plan count refuses the whole active-treatment population and list", async () => {
    const { b } = await brief([
      { id: "a", name: "Ann", plans: 1, bookings: [] },
      { id: "b", name: "Ben", plans: 0, planCountEmbed: [], bookings: [] },
    ]);
    expectUnknown(b, "activeTreatment", "depth", "withoutFutureBooking", "worklist");
    expect(reasonOf(b.clients.activeTreatment)).toMatch(/could not be read/i);
  });
  it.each<{ name: string; embed: unknown }>([
    { name: "absent embed", embed: [] },
    { name: "null embed", embed: null },
    { name: "non-numeric count", embed: [{ count: "many" }] },
    { name: "NaN count", embed: [{ count: Number.NaN }] },
    { name: "negative count", embed: [{ count: -1 }] },
    { name: "not an array", embed: { count: 1 } },
  ])("a MALFORMED plan count ($name) takes the same UNKNOWN path as a missing one", async ({
    embed,
  }) => {
    const { b } = await brief([
      { id: "a", plans: 1, bookings: [] },
      { id: "b", plans: 0, planCountEmbed: embed, bookings: [] },
    ]);
    expectUnknown(b, "activeTreatment", "depth");
  });
  it("a VALID ZERO plan count is a fact, not an absence", async () => {
    const { b } = await brief([
      { id: "a", plans: 1, bookings: [] },
      { id: "b", plans: 0, bookings: [] },
    ]);
    expect(b.clients.activeTreatment).toEqual(yes(1));
    expect(b.clients.activeTreatmentWithoutFutureBooking).toEqual(yes(1));
    expect(b.depth).toEqual(depth(1, 0, 0, 0));
  });
  it("a VALID POSITIVE plan count works normally", async () => {
    const { b } = await brief([{ id: "a", plans: 3, bookings: [booking()] }]);
    expect(b.clients.activeTreatment).toEqual(yes(1));
    expect(b.depth).toEqual(depth(0, 1, 0, 0));
  });
  it("an unreadable plan count leaves booking-only figures independently truthful", async () => {
    const { b } = await brief([
      { id: "a", plans: 0, planCountEmbed: [], bookings: [booking()] },
      { id: "b", plans: 1, bookings: [] },
    ]);
    expectUnknown(b, "activeTreatment", "depth");
    expect(b.futureTreatmentMinutes).toEqual(yes(60));
    expect(b.clients.totalRecords).toEqual(yes(2));
  });
  it("an all-unreadable studio says the plans could not be READ, not that there are none", async () => {
    const { b } = await brief([{ id: "a", plans: 0, planCountEmbed: [], bookings: [] }]);
    expect(reasonOf(b.clients.activeTreatment)).toMatch(/could not be read/i);
    expect(reasonOf(b.clients.activeTreatment)).not.toMatch(/It is not zero/);
  });
  it("reports the treatment time booked, and who is holding nothing", async () => {
    const { b } = await brief([
      { id: "c0", plans: 1, bookings: [booking()] },
      { id: "c1", plans: 1, bookings: [] },
    ]);
    expect(b.futureTreatmentMinutes).toEqual(yes(60));
    expect(b.clients.activeTreatmentWithoutFutureBooking).toEqual(yes(1));
    expect(b.depth).toEqual(depth(1, 1, 0, 0));
  });
  it("a booking with NO SERVICE is UNKNOWN, and takes its dependent figures with it", async () => {
    const { b } = await brief([{ id: "c0", plans: 1, bookings: [booking({ service: null })] }]);
    expectUnknown(b, "minutes", "depth", "withoutFutureBooking");
    expect(reasonOf(b.futureTreatmentMinutes)).toMatch(/no service on record/i);
    expect(b.clients.totalRecords).toEqual(yes(1));
    expect(b.clients.activeTreatment).toEqual(yes(1));
  });
  it("an unclassifiable booking OUTSIDE the active population spares booking depth", async () => {
    const { b } = await brief([
      { id: "c0", plans: 1, bookings: [] },
      { id: "stranger", plans: 0, bookings: [booking({ service: null })] },
    ]);
    expectUnknown(b, "minutes");
    expect(b.depth).toEqual(depth(1, 0, 0, 0));
    expect(b.clients.activeTreatmentWithoutFutureBooking).toEqual(yes(1));
  });
  it("a CANCELLED service-less booking does not contaminate anything", async () => {
    const { b } = await brief([
      { id: "c0", plans: 1, bookings: [booking({ status: "cancelled", service: null })] },
    ]);
    expect(b.futureTreatmentMinutes).toEqual(yes(0));
    expect(b.clients.activeTreatmentWithoutFutureBooking).toEqual(yes(1));
  });
});
