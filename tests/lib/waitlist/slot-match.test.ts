import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { matchSlot, type MatchCandidate, type OpenedSlot } from "@/lib/waitlist/slot-match";
import { buildDaySlots, protectedIntervals, type ReservationRow } from "@/lib/booking/slots";
import { utcInstantFromLocal } from "@/lib/booking/tz";
const SAT: OpenedSlot = { practitionerId: "p1", startsAt: "2026-11-28T15:00:00Z", durationMinutes: 60, timeZone: "America/Toronto", bufferMinutes: 15, closesAt: "2026-12-31T00:00:00Z", busy: [] };
const TUE: OpenedSlot = { ...SAT, startsAt: "2026-11-24T15:00:00Z" };
const c = (entryId: string, o: Partial<MatchCandidate> = {}): MatchCandidate => ({ entryId, joinedAt: "2026-10-01T00:00:00Z", dayPreference: null, practitionerId: null, minimumMinutes: null, ...o });
const ids = (r: ReturnType<typeof matchSlot>) => (r.ok ? r.eligible.map((x) => x.entryId) : []);
const why = (r: ReturnType<typeof matchSlot>) => (r.ok ? Object.fromEntries(r.excluded.map((x) => [x.entryId, x.reason])) : {});
describe("matchSlot", () => {
  it("a named practitioner is a requirement; any matches every practitioner", () => {
    const r = matchSlot(SAT, [c("any"), c("mine", { practitionerId: "p1" }), c("other", { practitionerId: "p2" })]);
    expect(ids(r).sort()).toEqual(["any", "mine"]);
    expect(why(r)).toEqual({ other: "other_practitioner" });
  });
  it("the slot must be at least as long as the person's minimum; exactly as long is enough", () => {
    const r = matchSlot(SAT, [c("equal", { minimumMinutes: 60 }), c("longer", { minimumMinutes: 90 }), c("none")]);
    expect(ids(r).sort()).toEqual(["equal", "none"]);
    expect(why(r)).toEqual({ longer: "slot_too_short" });
  });
  it("day preference is read in the STUDIO's zone, not UTC", () => {
    const lateSunday: OpenedSlot = { ...SAT, startsAt: "2026-11-30T03:00:00Z" };
    expect(ids(matchSlot(lateSunday, [c("wd", { dayPreference: "weekdays" }), c("we", { dayPreference: "weekends" })]))).toEqual(["we"]);
    expect(ids(matchSlot(TUE, [c("wd", { dayPreference: "weekdays" }), c("we", { dayPreference: "weekends" }), c("both", { dayPreference: "both" })])).sort()).toEqual(["both", "wd"]);
    expect(why(matchSlot(TUE, [c("we", { dayPreference: "weekends" })]))).toEqual({ we: "day_not_preferred" });
  });
  it("the weekday changes at the STUDIO's midnight, exactly: one second either side (winter, then across the autumn clock change)", () => {
    const at = (iso: string, pref: "weekdays" | "weekends") => ids(matchSlot({ ...SAT, startsAt: iso }, [c("x", { dayPreference: pref })])).length === 1;
    expect(at("2026-11-28T04:59:59Z", "weekdays")).toBe(true);
    expect(at("2026-11-28T05:00:00Z", "weekends")).toBe(true);
    expect(at("2026-11-28T05:00:00Z", "weekdays")).toBe(false);
    expect(at("2026-11-03T04:59:59Z", "weekdays")).toBe(true);
    expect(at("2026-11-02T04:59:59Z", "weekends")).toBe(true);
    expect(at("2026-11-02T05:00:00Z", "weekdays")).toBe(true);
  });
  it("a start with no time of day is refused: it would be read as UTC midnight, the previous evening in the studio's zone", () => {
    expect(matchSlot({ ...SAT, startsAt: "2026-11-28" }, [c("a")])).toEqual({ ok: false, reason: "invalid_slot" });
  });
  it("orders by the original join date, ties by entry id, an unknown join date last, and never by input order", () => {
    const list = [c("c", { joinedAt: null }), c("b", { joinedAt: "2026-09-01T00:00:00Z" }), c("a", { joinedAt: "2026-09-01T00:00:00Z" }), c("z", { joinedAt: "2026-08-01T00:00:00Z" }), c("bad", { joinedAt: "not a date" })];
    const forward = ids(matchSlot(SAT, list));
    expect(forward).toEqual(["z", "a", "b", "bad", "c"]);
    expect(ids(matchSlot(SAT, [...list].reverse()))).toEqual(forward);
  });
  it("refuses an unusable slot instead of guessing", () => {
    for (const bad of [{ ...SAT, startsAt: "nope" }, { ...SAT, timeZone: "Not/AZone" }, { ...SAT, durationMinutes: 0 }, { ...SAT, durationMinutes: Number.NaN }, { ...SAT, practitionerId: "" }]) {
      expect(matchSlot(bad, [c("a")])).toEqual({ ok: false, reason: "invalid_slot" });
    }
  });
  it("every candidate is either eligible or excluded with one reason, and none is lost", () => {
    const list = [c("a"), c("b", { practitionerId: "p2" }), c("d", { minimumMinutes: 999 }), c("e", { dayPreference: "weekdays" })];
    const r = matchSlot(SAT, list);
    if (!r.ok) throw new Error("slot");
    expect(r.eligible.length + r.excluded.length).toBe(list.length);
    expect(why(r)).toEqual({ b: "other_practitioner", d: "slot_too_short", e: "day_not_preferred" });
  });
  it("counts the required buffer after the appointment: an opening followed too closely by the next booking is not a match", () => {
    const start = Date.parse(SAT.startsAt);
    const nextAt = (min: number) => [{ start: start + min * 60_000, end: start + (min + 60) * 60_000 }];
    const tight = matchSlot({ ...SAT, busy: nextAt(60) }, [c("sixty", { minimumMinutes: 60 }), c("open")]);
    expect(ids(tight)).toEqual([]);
    expect(why(tight)).toEqual({ sixty: "buffer_does_not_fit", open: "buffer_does_not_fit" });
    expect(ids(matchSlot({ ...SAT, busy: nextAt(74) }, [c("sixty", { minimumMinutes: 60 })]))).toEqual([]);
    expect(ids(matchSlot({ ...SAT, busy: nextAt(75) }, [c("sixty", { minimumMinutes: 60 })]))).toEqual(["sixty"]);
    expect(ids(matchSlot({ ...SAT, busy: nextAt(60) }, [c("forty-five", { minimumMinutes: 45 })]))).toEqual(["forty-five"]);
  });
  it("needs no buffer against the closing time, as the booking engine does, but the appointment itself must end by close", () => {
    const close = (min: number) => new Date(Date.parse(SAT.startsAt) + min * 60_000).toISOString();
    expect(ids(matchSlot({ ...SAT, closesAt: close(60) }, [c("sixty", { minimumMinutes: 60 })]))).toEqual(["sixty"]);
    expect(why(matchSlot({ ...SAT, closesAt: close(59) }, [c("sixty", { minimumMinutes: 60 })]))).toEqual({ sixty: "buffer_does_not_fit" });
  });
  it("a busy time that runs into the opening's start blocks it, whatever the buffer", () => {
    const start = Date.parse(SAT.startsAt);
    const busy = [{ start: start - 60 * 60_000, end: start + 60_000 }];
    expect(why(matchSlot({ ...SAT, bufferMinutes: 0, busy }, [c("a")]))).toEqual({ a: "buffer_does_not_fit" });
    expect(ids(matchSlot({ ...SAT, bufferMinutes: 0, busy: [{ start: start - 60 * 60_000, end: start }] }, [c("a")]))).toEqual(["a"]);
  });
  it("a negative buffer counts as none, as in the booking engine; an unusable buffer, close or busy time is refused", () => {
    const start = Date.parse(SAT.startsAt);
    expect(ids(matchSlot({ ...SAT, bufferMinutes: -30, busy: [{ start: start + 60 * 60_000, end: start + 120 * 60_000 }] }, [c("a")]))).toEqual(["a"]);
    expect(why(matchSlot({ ...SAT, bufferMinutes: -30, busy: [{ start: start + 45 * 60_000, end: start + 120 * 60_000 }] }, [c("a")]))).toEqual({ a: "buffer_does_not_fit" });
    for (const bad of [{ ...SAT, bufferMinutes: Number.NaN }, { ...SAT, closesAt: "nope" }, { ...SAT, closesAt: "2026-11-28" }, { ...SAT, closesAt: SAT.startsAt }, { ...SAT, busy: [{ start: Number.NaN, end: start }] }]) {
      expect(matchSlot(bad, [c("a")])).toEqual({ ok: false, reason: "invalid_slot" });
    }
  });
  it("agrees with the booking engine on every buffer, neighbour and closing edge: a match is exactly a start the engine would offer", () => {
    const TZ = "America/Toronto";
    const DATE = "2026-07-06";
    const at = (hhmm: string) => utcInstantFromLocal(DATE, hhmm, TZ).toISOString();
    const cancelled: ReservationRow = { starts_at: at("10:00"), ends_at: at("11:00"), source_kind: "appointment", source_id: "cancelled" };
    const neighbours: Array<ReservationRow | null> = [null];
    for (const t of ["11:00", "11:15", "11:20", "11:45"]) {
      neighbours.push({ starts_at: at(t), ends_at: at("12:30"), source_kind: "appointment", source_id: `a-${t}` });
      neighbours.push({ starts_at: at(t), ends_at: at("12:30"), source_kind: "blockout", source_id: `b-${t}` });
    }
    neighbours.push({ starts_at: at("08:30"), ends_at: at("09:50"), source_kind: "appointment", source_id: "before" });
    let matched = 0;
    let refused = 0;
    for (const buffer of [0, 15, 30, -5]) {
      for (const closeTime of ["11:00", "11:30", "17:00"]) {
        for (const n of neighbours) {
          for (const minutes of [30, 45, 60]) {
            const reservations = n ? [cancelled, n] : [cancelled];
            const exclude = { sourceKind: "appointment" as const, sourceId: "cancelled" };
            const offered = buildDaySlots({ dateStr: DATE, tz: TZ, duration: minutes, buffer: Math.max(0, buffer), openTime: "09:00", closeTime, reservations, excludeReservation: exclude })
              .some((s) => s.start === at("10:00"));
            const slot: OpenedSlot = { practitionerId: "p1", startsAt: at("10:00"), durationMinutes: 60, timeZone: TZ, bufferMinutes: buffer, closesAt: at(closeTime), busy: protectedIntervals(reservations, buffer, exclude) };
            const fits = ids(matchSlot(slot, [c("x", { minimumMinutes: minutes })])).length === 1;
            expect({ buffer, closeTime, n: n?.source_id ?? null, minutes, fits }).toEqual({ buffer, closeTime, n: n?.source_id ?? null, minutes, fits: offered });
            if (offered) matched += 1;
            else refused += 1;
          }
        }
      }
    }
    expect(matched).toBeGreaterThan(20);
    expect(refused).toBeGreaterThan(20);
  }, 30_000);
  it("stays a pure rule: no imports, no reads, no clock, wired to nothing", () => {
    const src = readFileSync("lib/waitlist/slot-match.ts", "utf8");
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/Date\.now|new Date\(\)|supabase|fetch\(|process\.env|await /);
  });
});
