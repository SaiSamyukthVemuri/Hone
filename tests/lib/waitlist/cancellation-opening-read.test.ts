import { beforeEach, describe, expect, it, vi } from "vitest";
const slotsFor = vi.fn();
const followUps = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/booking/public-slot-range", () => ({ fetchPublicSlotsForDates: (...a: unknown[]) => slotsFor(...a) }));
vi.mock("@/lib/waitlist/followups-owner", () => ({ readFollowUps: (...a: unknown[]) => followUps(...a) }));
import { loadCancellationOpening, readFreedTime, type OpeningViewer } from "@/lib/waitlist/cancellation-opening-read";

const ID = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2027-01-01T12:00:00Z");
const owner: OpeningViewer = { studio: { id: "studio-1", slug: "studio", timezone: "America/Toronto", buffer_minutes: 0 }, practitioner: { role: "owner", user_id: "u1" } };
const member: OpeningViewer = { ...owner, practitioner: { role: "practitioner", user_id: "u2" } };
const APPT = { id: ID, starts_at: "2027-01-05T19:00:00Z", ends_at: "2027-01-05T20:00:00Z", status: "cancelled", practitioner_id: "p1", practitioner: { display_name: "Ada Example" } };

type Answer = { data: unknown; error: unknown };
function fakeDb(tables: Record<string, Answer>) {
  const calls: Array<{ table: string; filters: Array<[string, unknown]> }> = [];
  const db = {
    from(table: string) {
      const call = { table, filters: [] as Array<[string, unknown]> };
      calls.push(call);
      const answer = tables[table] ?? { data: [], error: null };
      const q: Record<string, unknown> = {};
      for (const m of ["select", "in", "is", "not", "lt", "lte", "gt", "gte", "limit", "order", "range"]) q[m] = () => q;
      q.eq = (c: string, v: unknown) => { call.filters.push([c, v]); return q; };
      q.maybeSingle = async () => answer;
      q.then = (ok: (a: Answer) => unknown, no: (e: unknown) => unknown) => Promise.resolve(answer).then(ok, no);
      return q;
    },
  };
  return { db: db as never, calls };
}
const TABLES = {
  new_client_waitlist_entries: { data: [
    { id: "e1", name: "First Person", status: "waiting", joined_at: "2026-11-01T00:00:00Z", joined_at_provenance: "form" },
    { id: "e2", name: " ", status: "waiting", joined_at: "2026-10-01T00:00:00Z", joined_at_provenance: "unknown" },
    { id: "e3", name: "Third Person", status: "invited", joined_at: "2026-10-02T00:00:00Z", joined_at_provenance: "form" },
  ], error: null },
  new_client_waitlist_entry_preferences: { data: [{ entry_id: "e1", preference: "weekdays" }], error: null },
  services: { data: [
    { id: "s1", name: "Consultation", modality: "consultation", active: true, default_duration_minutes: 30 },
    { id: "s2", name: "Upper lip", modality: "electrolysis", active: true, default_duration_minutes: 15 },
    { id: "s3", name: "Old consultation", modality: "consultation", active: false, default_duration_minutes: 30 },
  ], error: null },
} satisfies Record<string, Answer>;
const freed = { appointmentId: ID, practitionerId: "p1", practitionerName: "Ada Example", startsAt: "2027-01-05T19:00:00Z", endsAt: "2027-01-05T20:00:00Z" };

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  slotsFor.mockReset().mockResolvedValue({ ok: true, slots: [{ start: "2027-01-05T19:00:00Z", end: "2027-01-05T19:30:00Z", startLabel: "" }], scanned: [], skippedOutsideHorizon: [] });
  followUps.mockReset().mockResolvedValue({ kind: "ok", rows: [] });
});

describe("reading the freed time", () => {
  it("reads it inside the owner's own studio", async () => {
    const { db, calls } = fakeDb({ appointments: { data: APPT, error: null } });
    expect(await readFreedTime(db, owner, ID, NOW)).toEqual({ kind: "ok", freed: { ...freed } });
    expect(calls[0]?.filters).toEqual([["id", ID], ["studio_id", "studio-1"]]);
  });
  it("a team member who is not the owner reaches no read at all", async () => {
    const { db, calls } = fakeDb({ appointments: { data: APPT, error: null } });
    expect(await readFreedTime(db, member, ID, NOW)).toEqual({ kind: "none" });
    expect(await loadCancellationOpening(db, member, freed, NOW)).toEqual({ kind: "unavailable" });
    expect(calls).toEqual([]);
    expect(slotsFor).not.toHaveBeenCalled();
  });
  it.each([
    ["another studio's or an unknown appointment", null],
    ["an appointment that is not cancelled", { ...APPT, status: "confirmed" }],
    ["a time that has started", { ...APPT, starts_at: "2027-01-01T11:59:00Z", ends_at: "2027-01-01T13:00:00Z" }],
  ])("offers nothing for %s", async (_, data) => {
    expect(await readFreedTime(fakeDb({ appointments: { data, error: null } }).db, owner, ID, NOW)).toEqual({ kind: "none" });
  });
  it("a failed read is not the same as nothing to fill", async () => {
    expect(await readFreedTime(fakeDb({ appointments: { data: null, error: { code: "57014" } } }).db, owner, ID, NOW)).toEqual({ kind: "unavailable" });
  });
});

describe("loading who fits", () => {
  it("asks the booking engine for active consultations only, on the freed day, and scopes every read to the studio", async () => {
    const { db, calls } = fakeDb(TABLES);
    const r = await loadCancellationOpening(db, owner, freed, NOW);
    expect(slotsFor.mock.calls.map((c) => c[0])).toEqual([{ slug: "studio", serviceId: "s1", dates: ["2027-01-05"] }]);
    for (const c of calls) expect(c.filters).toContainEqual(["studio_id", "studio-1"]);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.opening.fits.map((p) => [p.name, p.joinedAt])).toEqual([["First Person", "2026-11-01T00:00:00Z"], ["Unnamed", null]]);
    expect(r.opening.invited).toEqual([{ entryId: "e3", name: "Third Person" }]);
  });
  it.each(["new_client_waitlist_entries", "new_client_waitlist_entry_preferences", "new_client_waitlist_invitations", "services"])("a failed read of %s is unavailable, never an empty list", async (table) => {
    const { db } = fakeDb({ ...TABLES, [table]: { data: null, error: { message: "x", code: "57014" } } });
    expect(await loadCancellationOpening(db, owner, freed, NOW)).toEqual({ kind: "unavailable" });
  });
  const invitation = (extra: Record<string, unknown>) => ({ data: [{ entry_id: "e3", expires_at: "2027-01-02T00:00:00Z", redeemed_at: null, ...extra }], error: null });
  it.each([
    ["invited", {}],
    ["ranOut", { expires_at: "2026-12-31T00:00:00Z" }],
    ["used", { redeemed_at: "2026-12-31T00:00:00Z" }],
  ] as const)("puts an invited person under %s from the invitation itself", async (group, extra) => {
    const { db } = fakeDb({ ...TABLES, new_client_waitlist_invitations: invitation(extra) });
    const r = await loadCancellationOpening(db, owner, freed, NOW);
    if (r.kind !== "ok") throw new Error("expected an opening");
    const { invited, ranOut, used } = r.opening;
    expect({ invited, ranOut, used }).toEqual({ invited: [], ranOut: [], used: [], [group]: [{ entryId: "e3", name: "Third Person" }] });
  });
  it("a live invitation wins over an older used one, in either order", async () => {
    const live = invitation({}).data[0]!;
    const used = invitation({ redeemed_at: "2026-12-01T00:00:00Z" }).data[0]!;
    for (const data of [[live, used], [used, live]]) {
      const r = await loadCancellationOpening(fakeDb({ ...TABLES, new_client_waitlist_invitations: { data, error: null } }).db, owner, freed, NOW);
      expect(r).toMatchObject({ kind: "ok", opening: { invited: [{ entryId: "e3" }], used: [] } });
    }
  });
  describe("when online booking offers no start here", () => {
    const OPEN = { is_open: true, open_time: "09:00", close_time: "17:00" };
    const read = async (extra: Record<string, Answer> = {}, buffer = 0) => {
      slotsFor.mockResolvedValue({ ok: true, slots: [], scanned: [], skippedOutsideHorizon: [] });
      const { db } = fakeDb({ ...TABLES, studio_availability_overrides: { data: OPEN, error: null }, ...extra });
      return loadCancellationOpening(db, { ...owner, studio: { ...owner.studio, buffer_minutes: buffer } }, freed, NOW);
    };
    const busy = (from: string, to: string): Answer => ({ data: [{ starts_at: from, ends_at: to, source_kind: "appointment", source_id: "x" }], error: null });
    it("says so when the time is free, unblocked and within hours", async () => {
      expect(await read()).toMatchObject({ kind: "ok", opening: { noTime: "not_offered" } });
    });
    it.each([
      ["booked again", { studio_calendar_reservations: busy("2027-01-05T19:00:00Z", "2027-01-05T20:00:00Z") }, 0],
      ["inside the buffer of another booking", { studio_calendar_reservations: busy("2027-01-05T18:00:00Z", "2027-01-05T19:00:00Z") }, 15],
      ["blocked", { studio_blockouts: { data: [{ starts_on: "2027-01-05", ends_on: "2027-01-05" }], error: null } }, 0],
      ["after closing", { studio_availability_overrides: { data: { ...OPEN, close_time: "14:00" }, error: null } }, 0],
      ["on a closed day", { studio_availability_overrides: { data: { ...OPEN, is_open: false }, error: null } }, 0],
    ] as Array<[string, Record<string, Answer>, number]>)("does not call the time free when it is %s", async (_, extra, buffer) => {
      expect(await read(extra, buffer)).toMatchObject({ kind: "ok", opening: { noTime: "taken_or_closed" } });
    });
    it.each(["studio_calendar_reservations", "studio_blockouts", "studio_availability_overrides"])("is unavailable when %s cannot be read", async (table) => {
      expect(await read({ [table]: { data: null, error: { message: "x", code: "57014" } } })).toEqual({ kind: "unavailable" });
    });
  });
  it("an unreadable calendar is unavailable, and closed days are simply no time", async () => {
    slotsFor.mockResolvedValue({ ok: false, error: "x" });
    expect(await loadCancellationOpening(fakeDb(TABLES).db, owner, freed, NOW)).toEqual({ kind: "unavailable" });
    slotsFor.mockResolvedValue({ ok: false, error: "x", reason: "no_open_days" });
    expect(await loadCancellationOpening(fakeDb(TABLES).db, owner, freed, NOW)).toMatchObject({ kind: "ok", opening: { noTime: "taken_or_closed", fits: [] } });
  });
  it("holds back a person with an open response, and stops when responses cannot be read", async () => {
    vi.stubEnv("WAITLIST_DECLINE_ANSWERS", "1");
    followUps.mockResolvedValue({ kind: "ok", rows: [{ entryId: "e1", status: "open" }, { entryId: "e2", status: "handled" }] });
    const r = await loadCancellationOpening(fakeDb(TABLES).db, owner, freed, NOW);
    expect(r).toMatchObject({ kind: "ok", opening: { fits: [{ entryId: "e2" }], notFit: [{ reason: "needs_review", people: [{ entryId: "e1" }] }] } });
    followUps.mockResolvedValue({ kind: "unknown" });
    expect(await loadCancellationOpening(fakeDb(TABLES).db, owner, freed, NOW)).toEqual({ kind: "unavailable" });
  });
});
