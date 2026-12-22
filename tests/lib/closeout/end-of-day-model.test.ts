import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import {
  buildEndOfDay,
  closeoutItems,
  endOfDayHref,
  listWords,
  nextCloseoutDay,
  resolveCloseoutDay,
  type CloseoutContext,
  type DayChart,
  type DayVisit,
} from "@/lib/closeout/end-of-day-model";

const A = "00000000-0000-4000-8000-000000000001";
const NOW = Date.parse("2026-11-02T22:00:00Z");
const ctx = (over: Partial<CloseoutContext> = {}): CloseoutContext => ({
  nowMs: NOW,
  todayLocal: "2026-11-02",
  viewerPractitionerId: "p-me",
  viewerIsOwner: true,
  paymentsUsed: true,
  ...over,
});
const chart = (over: Partial<DayChart> = {}): DayChart => ({
  id: "s1",
  startedAt: "2026-11-02T15:00:00Z",
  chartedAreas: 1,
  blockIdsMissingLot: [],
  aftercareExplainedAt: "2026-11-02T15:40:00Z",
  chartCompletedAt: "2026-11-02T15:45:00Z",
  chartCompletionTracked: true,
  ...over,
});
const visit = (over: Partial<DayVisit> = {}): DayVisit => ({
  appointmentId: A,
  status: "completed",
  startsAt: "2026-11-02T15:00:00Z",
  endsAt: "2026-11-02T15:45:00Z",
  client: { id: "c1", displayName: "Ada Example", email: "ada@example.test", archived: false, missingDetails: [] },
  service: { name: "Electrolysis", consultation: false },
  practitioner: { id: "p-me", name: "Robin Example" },
  charts: [chart()],
  postcare: { configured: true, sentAt: "2026-11-02T16:00:00Z", failedAt: null, claimedAt: null, attempts: 1 },
  intake: "reviewed",
  formsToSign: 0,
  payment: { state: "paid", billed: false, transferPending: false },
  hasNextVisit: true,
  ...over,
});
const pay = (state: AppointmentPaymentState, over = {}) => ({ state, billed: false, transferPending: false, ...over });
const only = (v: DayVisit, c = ctx()) => closeoutItems(v, c).map((i) => [i.kind, i.group, i.action.type === "link" ? i.action.href : `checkout:${i.action.appointmentId}`]);

describe("a visit with everything done", () => {
  it("has nothing left and sits under finished", () => {
    expect(only(visit())).toEqual([]);
    const day = buildEndOfDay([visit()], ctx());
    expect([day.open.length, day.waiting.length, day.finished.length, day.todoCount]).toEqual([0, 0, 1, 0]);
  });
});

describe("each open thing links to where it is finished", () => {
  it("a past visit nobody marked goes to the visit, never called a no-show", () => {
    const v = visit({ status: "confirmed", charts: [], payment: null });
    expect(only(v)).toEqual([["outcome", "todo", `/calendar/${A}`]]);
  });
  it("a past visit with a chart goes to Finish appointment, and says when nothing is charted", () => {
    const v = visit({ status: "confirmed", charts: [chart({ chartedAreas: 0, aftercareExplainedAt: null, chartCompletedAt: null })] });
    const items = closeoutItems(v, ctx());
    expect(only(v)).toEqual([["unfinished", "todo", "/clients/c1/sessions/s1#finish-appointment"]]);
    expect(items[0]!.detail).toContain("nothing is charted");
  });
  it("a completed visit with no chart starts one, and an empty chart opens it", () => {
    expect(only(visit({ charts: [] }))).toEqual([["charting", "todo", `/clients/c1/sessions/new?appointment_id=${A}`]]);
    expect(only(visit({ charts: [chart({ chartedAreas: 0 })] }))).toEqual([["charting", "todo", "/clients/c1/sessions/s1#chart-treatment"]]);
  });
  it("another practitioner's missing chart names them and opens the visit, because only they can start it", () => {
    const v = visit({ charts: [], practitioner: { id: "p-2", name: "Sky Example" } });
    const [i] = closeoutItems(v, ctx());
    expect(i!.detail).toBe("Only Sky Example can start this chart.");
    expect(i!.action).toEqual({ type: "link", label: "Open visit", href: `/calendar/${A}` });
  });
  it("an open chart, unmarked aftercare and a missing probe lot each get their own line", () => {
    const v = visit({ charts: [chart({ chartCompletedAt: null, aftercareExplainedAt: null, blockIdsMissingLot: ["b7", "b8"] })] });
    expect(only(v)).toEqual([
      ["chart_open", "todo", "/clients/c1/sessions/s1#finish-appointment"],
      ["aftercare", "todo", "/clients/c1/sessions/s1#finish-appointment"],
      ["probe_lot", "todo", "/clients/c1/sessions/s1?chart=b7"],
    ]);
  });
  it("a chart left open is listed as soon as the visit is over, without the four hour wait Needs attention gives it", () => {
    const late = { startsAt: "2026-11-02T21:00:00Z", charts: [chart({ startedAt: "2026-11-02T21:00:00Z", chartCompletedAt: null })] };
    const finish = "/clients/c1/sessions/s1#finish-appointment";
    expect(only(visit({ ...late, endsAt: "2026-11-02T21:45:00Z" }))).toEqual([["chart_open", "todo", finish]]);
    expect(only(visit({ ...late, endsAt: "2026-11-02T22:30:00Z" }))).toEqual([["chart_open", "todo", finish]]);
    expect(only(visit({ ...late, endsAt: "2026-11-02T21:45:00Z", status: "confirmed" })).map((i) => i[0])).toEqual(["unfinished", "chart_open"]);
    const running = buildEndOfDay([visit({ ...late, endsAt: "2026-11-02T22:30:00Z", status: "confirmed" })], ctx());
    expect([running.upcoming, running.todoCount]).toEqual([1, 0]);
  });
  it("a chart from before finishing was tracked is not called open", () => {
    expect(only(visit({ charts: [chart({ chartCompletedAt: null, chartCompletionTracked: false })] }))).toEqual([]);
  });
  it("missing client details are named", () => {
    const v = visit({ client: { ...visit().client, missingDetails: ["date of birth", "address"] } });
    expect(closeoutItems(v, ctx())[0]).toMatchObject({ kind: "client_details", detail: "Add date of birth and address.", action: { href: "/clients/c1/edit" } });
  });
  it("an intake the client sent is work; one they have not sent is waiting", () => {
    expect(only(visit({ intake: "submitted" }))).toEqual([["intake_review", "todo", "/clients/c1/intake"]]);
    expect(only(visit({ intake: "in_progress" }))).toEqual([["intake_incomplete", "waiting", "/clients/c1/intake"]]);
  });
  it("an unsigned form waits on the client, except for a consultation", () => {
    expect(only(visit({ formsToSign: 1 }))).toEqual([["consent", "waiting", "/clients/c1?tab=health"]]);
    expect(only(visit({ formsToSign: 1, service: { name: "Consultation", consultation: true } }))).toEqual([]);
  });
  it("a failed aftercare email is work; one not sent and no next visit are quiet follow-ups", () => {
    const postcare = { configured: true, sentAt: null, failedAt: null, claimedAt: null, attempts: 0 };
    expect(only(visit({ postcare: { ...postcare, failedAt: "2026-11-02T16:00:00Z" } }))[0]![0]).toBe("postcare_failed");
    const v = visit({ postcare, hasNextVisit: false });
    expect(only(v)).toEqual([
      ["postcare", "follow_up", "/clients/c1/sessions/s1#finish-appointment"],
      ["rebook", "follow_up", `/calendar?view=week&day=2026-11-02&rebook=${A}`],
    ]);
    const day = buildEndOfDay([v], ctx());
    expect([day.finished.length, day.todoCount]).toEqual([1, 0]);
  });
  it("an unknown next visit is not reported as none", () => {
    expect(only(visit({ hasNextVisit: null }))).toEqual([]);
  });
});

describe("payments", () => {
  it.each<[AppointmentPaymentState, string | null, string]>([
    ["paid", null, ""],
    ["free", null, ""],
    ["refunded", null, ""],
    ["refunded_full", null, ""],
    ["settled_cash", null, ""],
    ["settled_waived", null, ""],
    ["chargeable", "payment_due", "todo"],
    ["no_session", "payment_due", "todo"],
    ["processing", "payment_unconfirmed", "todo"],
    ["refund_action", "refund_review", "todo"],
    ["refund_needs_review", "refund_review", "todo"],
    ["refund_review", "refund_review", "todo"],
    ["refund_pending", "refund_pending", "waiting"],
    ["settled_owing", "payment_owing", "waiting"],
    ["settled_collected_none", "payment_owing", "waiting"],
    ["settled_cash_part", "payment_owing", "waiting"],
  ])("%s reads as %s", (state, kind, group) => {
    const [i] = closeoutItems(visit({ payment: pay(state) }), ctx());
    expect(i?.kind ?? null).toBe(kind);
    expect(i?.group ?? "").toBe(group);
  });
  it("opens checkout in place for an unpaid completed visit", () => {
    expect(only(visit({ payment: pay("chargeable") }))).toEqual([["payment_due", "todo", `checkout:${A}`]]);
  });
  it("an unread payment is not a line, a billed one still open is", () => {
    expect(only(visit({ payment: pay("unavailable") }))).toEqual([]);
    expect(only(visit({ payment: pay("unavailable", { billed: true }) }))[0]![0]).toBe("payment_unconfirmed");
  });
  it("a transfer waiting to be confirmed says so instead of not paid", () => {
    const [i, ...rest] = closeoutItems(visit({ payment: pay("chargeable", { billed: true, transferPending: true }) }), ctx());
    expect(i).toMatchObject({ kind: "payment_unconfirmed", detail: "A transfer is waiting to be confirmed." });
    expect(rest).toEqual([]);
  });
  it("does not chase payments in a studio that has never recorded one, or before the visit is completed", () => {
    expect(only(visit({ payment: pay("chargeable") }), ctx({ paymentsUsed: false }))).toEqual([]);
    expect(only(visit({ status: "confirmed", payment: pay("chargeable") })).map((i) => i[0])).toEqual(["unfinished"]);
  });
  it("a practitioner who is not the owner never gets a payment line", () => {
    for (const s of ["chargeable", "processing", "settled_owing", "refund_review"] as const) {
      expect(only(visit({ payment: pay(s, { transferPending: true }) }), ctx({ viewerIsOwner: false }))).toEqual([]);
    }
  });
});

describe("which visits count", () => {
  it("skips cancelled visits, counts visits still to come, and orders by time", () => {
    const day = buildEndOfDay([
      visit({ appointmentId: "late", startsAt: "2026-11-02T18:00:00Z", charts: [] }),
      visit({ appointmentId: "early", startsAt: "2026-11-02T14:00:00Z", charts: [] }),
      visit({ status: "cancelled", charts: [] }),
      visit({ status: "confirmed", startsAt: "2026-11-02T21:50:00Z", endsAt: "2026-11-02T22:30:00Z" }),
    ], ctx());
    expect(day.open.map((v) => v.key)).toEqual(["early", "late"]);
    expect([day.upcoming, day.todoCount, day.finished.length]).toEqual([1, 2, 0]);
  });
  it("a no-show needs no chart, only money that moved and an offer to rebook", () => {
    expect(only(visit({ status: "no_show", charts: [], formsToSign: 1, payment: pay("no_session"), hasNextVisit: false })).map((i) => i[0])).toEqual(["rebook"]);
  });
  it("an archived client gets no chart or form reminders, but money still shows", () => {
    const v = visit({ charts: [], client: { ...visit().client, archived: true }, formsToSign: 1, payment: pay("refund_review"), hasNextVisit: false });
    expect(only(v).map((i) => i[0])).toEqual(["refund_review"]);
  });
  it("a chart with no booking is judged on its chart", () => {
    const walkIn = visit({ appointmentId: null, status: null, endsAt: null, charts: [chart({ chartedAreas: 0, aftercareExplainedAt: null })], payment: null });
    expect(only(walkIn)).toEqual([["charting", "todo", "/clients/c1/sessions/s1#chart-treatment"]]);
  });
  it("a visit with no booking says its payment was not checked, to the owner only", () => {
    const walkIn = visit({ appointmentId: null, status: null, endsAt: null, payment: null });
    const flags = (c: CloseoutContext) => buildEndOfDay([walkIn, visit()], c).finished.map((v) => v.paymentUntracked);
    expect(flags(ctx())).toEqual([true, false]);
    expect(flags(ctx({ viewerIsOwner: false }))).toEqual([false, false]);
  });
});

describe("day and links", () => {
  it("never opens a day after today", () => {
    expect(resolveCloseoutDay("2026-11-05", "2026-11-02")).toBe("2026-11-02");
    expect(resolveCloseoutDay("2026-11-01", "2026-11-02")).toBe("2026-11-01");
    expect(resolveCloseoutDay("nonsense", "2026-11-02")).toBe("2026-11-02");
    expect(nextCloseoutDay("2026-11-01", "2026-11-02")).toBe("2026-11-02");
    expect(nextCloseoutDay("2026-11-02", "2026-11-02")).toBeNull();
  });
  it("keeps the day and the scope in the address", () => {
    expect(endOfDayHref({ day: "2026-11-02", todayLocal: "2026-11-02", who: null })).toBe("/dashboard/end-of-day");
    expect(endOfDayHref({ day: "2026-11-01", todayLocal: "2026-11-02", who: "mine" })).toBe("/dashboard/end-of-day?day=2026-11-01&who=mine");
  });
  it("joins words plainly", () => {
    expect([listWords([]), listWords(["a"]), listWords(["a", "b", "c"])]).toEqual(["", "a", "a, b and c"]);
  });
});
