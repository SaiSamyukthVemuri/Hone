import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { AssembleAppointment } from "@/lib/finance/statement-document-assemble";
import type { StatementCardRow } from "@/lib/finance/statement";
import { buildOverview, type OverviewInput, type WindowData } from "@/lib/business-analytics/overview-model";
import { resolvePeriod, windowInstants } from "@/lib/business-analytics/period";
import { buildSourcesTable, SOURCE_ROWS, sourceKeyOf, type SourcesTable } from "@/lib/business-analytics/sources-model";

// HON-222. Synthetic appointments in a studio on Mountain time. The month of November 2026 opens on the day daylight time ends (1 Nov),
// so the first boundary is at UTC-6 and the last at UTC-7.
const TZ = "America/Denver";
const NOW = "2026-12-05T18:00:00Z";
const appt = (id: string, status: string, startsAt: string, clientId: string, practitionerId: string | null = "pr-1"): AssembleAppointment => ({ id, clientId, startsAt, status, practitionerId, serviceId: null, durationMinutes: 60 });
const card = (appointmentId: string, amountCents: number, over: Partial<StatementCardRow> = {}): StatementCardRow => ({
  appointmentId, chargeReason: "session_payment", status: "succeeded", amountCents, currency: "usd", refundStatus: null, refundAmountCents: null,
  providerRefundStatus: null, stripeRefundId: null, cumulativeFullRefundVerified: false, stripeLivemode: true, ...over,
});
const cash = (appointmentId: string, amountCents: number) => ({ appointmentId, method: "paid_cash", amountCents, currency: "usd", quotedAmountCents: amountCents });

const appointments: AssembleAppointment[] = [
  appt("first-edge", "completed", "2026-11-01T06:30:00Z", "c-new-google"), //   00:30 MDT on 1 Nov: inside. Google. card 10000
  appt("last-edge", "completed", "2026-12-01T06:30:00Z", "c-returning"), //     23:30 MST on 30 Nov: inside. Instagram. cash 5000
  appt("second-visit", "completed", "2026-11-10T17:00:00Z", "c-new-google"), // same new client again, no source. cash 4000
  appt("noshow", "no_show", "2026-11-12T17:00:00Z", "c-noshow"), //               friend. no-show fee 2500
  appt("cancelled", "cancelled", "2026-11-13T17:00:00Z", "c-cancelled"), //       google. nothing
  appt("refunded", "completed", "2026-11-14T17:00:00Z", "c-refunded", "pr-2"), // studio website. card 8000 refunded in full
  appt("partial", "completed", "2026-11-15T17:00:00Z", "c-partial", "pr-2"), //   stored value the form never offered. card 6000, 2000 refunded
  appt("blank", "completed", "2026-11-16T17:00:00Z", "c-blank", "pr-2"), //       blank source. cash 3000
  appt("upcoming", "confirmed", "2026-11-17T17:00:00Z", "c-upcoming"), //         instagram, paid ahead 1500 by cash
];
const money = {
  cardRows: [
    card("first-edge", 10000),
    card("noshow", 2500, { chargeReason: "no_show_fee" }),
    card("refunded", 8000, { refundStatus: "succeeded", refundAmountCents: 8000, providerRefundStatus: "succeeded" }),
    card("partial", 6000, { refundStatus: "succeeded", refundAmountCents: 2000, providerRefundStatus: "succeeded" }),
  ],
  settlementRows: [cash("last-edge", 5000), cash("second-visit", 4000), cash("blank", 3000), { ...cash("upcoming", 1500), quotedAmountCents: null }],
  legacyFeeRows: [],
};
const sources = new Map<string, string | null>([
  ["first-edge", "google"],
  ["last-edge", "instagram"],
  ["second-visit", null],
  ["noshow", "friend_or_referral"],
  ["cancelled", "google"],
  ["refunded", "studio_website"],
  ["partial", "=HYPERLINK(\"http://x\")"],
  ["blank", "   "],
  ["upcoming", "instagram"],
]);
const period = (() => {
  const r = resolvePeriod({ kind: "custom", today: "2026-12-05", from: "2026-11-01", to: "2026-11-30" });
  if (!r.ok) throw new Error(r.error);
  return r.period;
})();
const history: AssembleAppointment[] = [appt("before", "completed", "2026-10-01T17:00:00Z", "c-returning")];
const window = (over: Partial<WindowData> = {}) => ({ ok: true as const, value: { appointments, money: { ok: true as const, value: money }, ...over } as WindowData });
const input = (over: Partial<OverviewInput> = {}): OverviewInput => ({
  timezone: TZ, currency: "usd", nowIso: NOW, period, filter: { kind: "all" },
  current: window(), comparison: { ok: false, reason: "read_failed" },
  history: { ok: true, value: { appointments: history } }, followThrough: { ok: true, value: { past: [], future: [] } },
  practitioners: [{ id: "pr-1", displayName: "Ada Example", active: true }, { id: "pr-2", displayName: "Grace Example", active: true }],
  classesRead: ["recorded_at_visit"], names: { ok: false }, sources: { ok: true, value: sources }, ...over,
});
const must = <T,>(f: { available: true; value: T } | { available: false; reason: string } | undefined): T => {
  if (!f) throw new Error("figure absent");
  if (!f.available) throw new Error(`unavailable: ${f.reason}`);
  return f.value;
};
const row = (t: SourcesTable, key: string) => {
  const r = t.rows.find((x) => x.key === key);
  if (!r) throw new Error(`no row ${key}`);
  return r;
};

describe("HON-222: the bookings-by-source table", () => {
  const v = buildOverview(input());
  const t = must(v.sources);

  it("is built when the source read is asked for, and not otherwise", () => {
    expect(v.sources).toBeDefined();
    expect(buildOverview(input({ sources: undefined })).sources).toBeUndefined();
  });

  it("lists every source the booking form offers, in its order, then Not recorded, with fixed labels only", () => {
    expect(t.rows.map((r) => r.key)).toEqual(["google", "instagram", "friend_or_referral", "existing_client", "studio_website", "other", "prefer_not_to_say", "not_recorded"]);
    expect(t.rows.map((r) => r.label)).toEqual(SOURCE_ROWS.map((r) => r.label));
    expect(JSON.stringify(t)).not.toContain("HYPERLINK");
  });

  it("a blank or missing source is Not recorded; a stored value the form never offered is Other, never shown raw", () => {
    expect(sourceKeyOf(null)).toBe("not_recorded");
    expect(sourceKeyOf(undefined)).toBe("not_recorded");
    expect(sourceKeyOf("   ")).toBe("not_recorded");
    expect(sourceKeyOf("google")).toBe("google");
    expect(sourceKeyOf(" google ")).toBe("google");
    expect(sourceKeyOf("=cmd")).toBe("other");
    expect(sourceKeyOf("prefer_not_to_say")).toBe("prefer_not_to_say");
  });

  it("bookings are completed visits, as on the Overview: no-shows, cancellations and bookings still to come are not counted", () => {
    expect(row(t, "google").bookings).toBe(1);
    expect(row(t, "instagram").bookings).toBe(1);
    expect(row(t, "friend_or_referral").bookings).toBe(0);
    expect(row(t, "studio_website").bookings).toBe(1);
    expect(row(t, "other").bookings).toBe(1);
    expect(row(t, "not_recorded").bookings).toBe(2);
    expect(t.total.bookings).toBe(must(v.completedVisits).count);
    expect(t.total.bookings).toBe(6);
  });

  it("new clients are the Overview's first-time clients, each under the source of their first completed visit in the period", () => {
    expect(row(t, "google").newClients).toBe(1);
    expect(row(t, "instagram").newClients).toBe(0);
    expect(row(t, "studio_website").newClients).toBe(1);
    expect(row(t, "other").newClients).toBe(1);
    expect(row(t, "not_recorded").newClients).toBe(1);
    expect(row(t, "friend_or_referral").newClients).toBe(0);
    expect(t.total.newClients).toBe(must(v.returning).firstTime);
    expect(t.total.newClients).toBe(4);
  });

  it("collected is the Overview's Collected (by visit date): fees on no-shows count, a full refund and an unresolved partial refund do not", () => {
    expect(row(t, "google").collectedCents).toBe(10000);
    expect(row(t, "instagram").collectedCents).toBe(5000 + 1500);
    expect(row(t, "friend_or_referral").collectedCents).toBe(2500);
    expect(row(t, "studio_website").collectedCents).toBe(0);
    expect(row(t, "other").collectedCents).toBe(0);
    expect(row(t, "not_recorded").collectedCents).toBe(4000 + 3000);
    expect(t.total.collectedCents).toBe(must(v.collected).headlineCents);
    expect(t.total.collectedCents).toBe(26000);
    expect(t.collected).toEqual({ available: true });
  });

  it("the period edges are the studio's local midnights across the daylight-time change", () => {
    const w = windowInstants(period.current, TZ);
    expect(w).toEqual({ startUtc: "2026-11-01T06:00:00.000Z", endUtc: "2026-12-01T07:00:00.000Z" });
    const outside = [appt("before-start", "completed", "2026-11-01T05:30:00Z", "c-early"), appt("after-end", "completed", "2026-12-01T07:30:00Z", "c-late")];
    const s = new Map(sources);
    for (const a of outside) s.set(a.id, "existing_client");
    const v2 = buildOverview(input({ current: window({ appointments: [...appointments, ...outside] }), sources: { ok: true, value: s } }));
    const t2 = must(v2.sources);
    expect(row(t2, "existing_client")).toMatchObject({ bookings: 0, newClients: 0, collectedCents: 0 });
    expect(row(t2, "google").bookings).toBe(1);
    expect(row(t2, "instagram").bookings).toBe(1);
  });

  it("a team-member filter narrows every column the way it narrows the Overview", () => {
    const f = buildOverview(input({ filter: { kind: "one", practitionerId: "pr-2" } }));
    const ft = must(f.sources);
    expect(ft.total.bookings).toBe(must(f.completedVisits).count);
    expect(ft.total.newClients).toBe(must(f.returning).firstTime);
    expect(ft.total.collectedCents).toBe(must(f.collected).headlineCents);
    expect(row(ft, "google")).toMatchObject({ bookings: 0, newClients: 0, collectedCents: 0 });
    expect(row(ft, "not_recorded")).toMatchObject({ bookings: 1, newClients: 1, collectedCents: 3000 });
  });

  it("a failed history read loses new clients only; a failed money read or unknown currency loses collected only", () => {
    const h = must(buildOverview(input({ history: { ok: false, reason: "read_failed" } })).sources);
    expect(h.newClients).toEqual({ available: false, reason: "read_failed" });
    expect(h.rows.every((r) => r.newClients === null)).toBe(true);
    expect(h.total.bookings).toBe(6);
    expect(h.total.collectedCents).toBe(26000);

    const m = must(buildOverview(input({ current: window({ money: { ok: false, reason: "read_failed" } }) })).sources);
    expect(m.collected).toEqual({ available: false, reason: "read_failed" });
    expect(m.rows.every((r) => r.collectedCents === null)).toBe(true);
    expect(m.total.bookings).toBe(6);

    const c = must(buildOverview(input({ currency: null })).sources);
    expect(c.collected).toEqual({ available: false, reason: "currency_unknown" });
  });

  it("when the Overview refuses its Collected total, the table shows no collected money rather than a different number", () => {
    const orphan = { ...money, cardRows: [...money.cardRows, card("not-in-this-window", 4000)] };
    const o = buildOverview(input({ current: window({ money: { ok: true, value: orphan } }) }));
    expect(o.collected).toEqual({ available: false, reason: "not_reconciled" });
    const t3 = must(o.sources);
    expect(t3.collected).toEqual({ available: false, reason: "not_reconciled" });
    expect(t3.total.collectedCents).toBeNull();
  });

  it("an appointment without a source answer, or a failed source read, shows nothing rather than a partial table", () => {
    const missing = new Map(sources);
    missing.delete("blank");
    expect(buildOverview(input({ sources: { ok: true, value: missing } })).sources).toEqual({ available: false, reason: "read_failed" });
    expect(buildOverview(input({ sources: { ok: false, reason: "read_failed" } })).sources).toEqual({ available: false, reason: "read_failed" });
    expect(buildOverview(input({ current: { ok: false, reason: "too_many_appointments" } })).sources).toEqual({ available: false, reason: "too_many_appointments" });
  });

  it("money split by source that does not add up to the total it was given is refused, never shown", () => {
    const fact = { appointmentId: "x1", clientId: "c1", localDate: "2026-11-05", practitionerId: null, status: "completed", startsAt: "2026-11-05T17:00:00Z" };
    const base = { window: period.current, filter: { kind: "all" as const }, current: [fact], history: { ok: true as const, facts: [] }, sourceOf: new Map([["x1", "google"]]) };
    const good = must(buildSourcesTable({ ...base, money: { ok: true, byAppointment: new Map([["x1", 700]]), totalCents: 700 } }));
    expect(good.total.collectedCents).toBe(700);
    const off = must(buildSourcesTable({ ...base, money: { ok: true, byAppointment: new Map([["x1", 700]]), totalCents: 701 } }));
    expect(off.collected).toEqual({ available: false, reason: "not_reconciled" });
    expect(off.rows.every((r) => r.collectedCents === null)).toBe(true);
  });
});
