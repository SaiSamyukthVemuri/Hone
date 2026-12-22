import { describe, expect, it } from "vitest";
import {
  buildFollowUps,
  dismissToken,
  followUpKey,
  isFollowUpStamp,
  isLaterChoice,
  laterToken,
  splitHidden,
  type FollowUpAppointment,
  type FollowUpClient,
  type FollowUpPlan,
} from "@/lib/retention/follow-up-model";

const TODAY = "2026-12-22";
const client = (id: string, over: Partial<FollowUpClient> = {}): FollowUpClient => ({ id, displayName: `Client ${id}`, pausedAt: null, ...over });
let n = 0;
const appt = (clientId: string, day: string, status: string, over: Partial<FollowUpAppointment> = {}): FollowUpAppointment => ({
  id: `a${++n}`, clientId, startsAt: `${day}T15:00:00Z`, status, serviceId: "treat", cancelledAt: null, cancelledBy: null, bookedAt: null, moved: false, ...over,
});
const build = (clients: FollowUpClient[], appointments: FollowUpAppointment[], plans: FollowUpPlan[] = []) =>
  buildFollowUps({ clients, appointments, plans, consultationServiceIds: new Set(["consult"]), timezone: "America/Toronto", todayLocal: TODAY });
const reasonOf = (appointments: FollowUpAppointment[], plans: FollowUpPlan[] = [], over: Partial<FollowUpClient> = {}) => {
  const l = build([client("c", over)], appointments, plans);
  const all = [...l.followUp, ...l.paused, ...l.finished];
  expect(all.length).toBeLessThanOrEqual(1);
  return all[0]?.reason ?? null;
};

describe("one reason per client", () => {
  it("a client seen once and not booked again has no next visit", () => {
    expect(reasonOf([appt("c", "2026-12-15", "completed")])).toBe("no_next_visit");
  });
  it("is overdue only past one and a half times their own usual gap", () => {
    const every28 = (last: string) => [appt("c", "2026-09-22", "completed"), appt("c", "2026-10-20", "completed"), appt("c", last, "completed")];
    expect(reasonOf(every28("2026-11-17"))).toBe("no_next_visit");
    expect(reasonOf([appt("c", "2026-09-01", "completed"), appt("c", "2026-09-29", "completed"), appt("c", "2026-10-27", "completed")])).toBe("overdue");
  });
  it("a cancellation after the last visit wins over overdue; one before a later visit does not count", () => {
    expect(reasonOf([appt("c", "2026-09-01", "completed"), appt("c", "2026-09-15", "completed"), appt("c", "2026-12-10", "cancelled")])).toBe("cancelled");
    expect(reasonOf([appt("c", "2026-12-01", "cancelled"), appt("c", "2026-12-15", "completed")])).toBe("no_next_visit");
  });
  it("a cancelled visit still ahead of today counts, and is the visit to rebook", () => {
    const gone = appt("c", "2027-01-05", "cancelled", { cancelledAt: "2026-12-20T15:00:00Z" });
    const row = build([client("c")], [appt("c", "2026-12-01", "completed"), gone]).followUp[0]!;
    expect(row).toMatchObject({ reason: "cancelled", eventDate: "2026-12-20", cancelledVisitDate: "2027-01-05", lastVisitDate: "2026-12-01", sourceAppointmentId: gone.id });
  });
  it("a visit made after the cancellation answers it, even when the cancelled visit was further ahead", () => {
    expect(reasonOf([appt("c", "2027-01-05", "cancelled", { cancelledAt: "2026-12-01T15:00:00Z" }), appt("c", "2026-12-10", "completed")])).toBe("no_next_visit");
  });
  it("only consultations so far is a consultation that did not convert; an unknown service is never called a consultation", () => {
    expect(reasonOf([appt("c", "2026-12-01", "completed", { serviceId: "consult" })])).toBe("consultation");
    expect(reasonOf([appt("c", "2026-12-01", "completed", { serviceId: null })])).toBe("no_next_visit");
    expect(reasonOf([appt("c", "2026-11-01", "completed", { serviceId: "consult" }), appt("c", "2026-12-10", "completed")])).toBe("no_next_visit");
  });
});

describe("a visit left open in the past", () => {
  const spring = ["2026-05-01", "2026-05-29", "2026-06-26", "2026-07-24"].map((d) => appt("c", d, "completed"));
  it("does not hide overdue when a later visit was finished", () => {
    expect(reasonOf(spring)).toBe("overdue");
    expect(build([client("c")], [appt("c", "2026-03-06", "confirmed"), ...spring]).followUp[0]).toMatchObject({ reason: "overdue", openVisitDate: null, usualGapDays: 28 });
    expect(reasonOf([...spring, appt("c", "2026-12-01", "confirmed")])).toBe("no_next_visit");
  });
  it("does not hide a consultation without treatment when it was itself an earlier consultation", () => {
    const consulted = appt("c", "2026-12-01", "completed", { serviceId: "consult" });
    expect(reasonOf([appt("c", "2026-11-01", "confirmed", { serviceId: "consult" }), consulted])).toBe("consultation");
    expect(reasonOf([appt("c", "2026-11-01", "confirmed"), consulted])).toBe("no_next_visit");
  });
});

describe("a moved or missed visit is not an unrebooked cancellation", () => {
  const moved = () => appt("c", "2026-12-10", "cancelled", { moved: true, cancelledBy: "client", cancelledAt: "2026-12-08T15:00:00Z" });
  it("a client who moved a visit and then missed it has no next visit, and the missed visit is named", () => {
    const row = build([client("c")], [appt("c", "2026-11-01", "completed"), moved(), appt("c", "2026-12-17", "no_show")]).followUp[0]!;
    expect(row).toMatchObject({ reason: "no_next_visit", cancelledVisitDate: null, missedVisitDate: "2026-12-17", stamp: "v1c0" });
  });
  it("a new client who moved once and then missed the visit is not listed", () => {
    expect(reasonOf([moved(), appt("c", "2026-12-17", "no_show")])).toBeNull();
  });
  it("a client who moved a visit and then cancelled the new one did cancel", () => {
    expect(build([client("c")], [moved(), appt("c", "2026-12-28", "cancelled", { cancelledAt: "2026-12-20T15:00:00Z" })]).followUp[0]).toMatchObject({ reason: "cancelled", cancelledVisitDate: "2026-12-28", stamp: "v0c1" });
  });
  it("a missed visit answers a cancellation only when it was later, or was booked after it", () => {
    const seen = appt("c", "2026-11-01", "completed");
    const gone = appt("c", "2027-01-05", "cancelled", { cancelledAt: "2026-12-01T15:00:00Z" });
    expect(reasonOf([seen, appt("c", "2026-12-10", "cancelled", { cancelledAt: "2026-12-08T15:00:00Z" }), appt("c", "2026-12-17", "no_show")])).toBe("no_next_visit");
    expect(reasonOf([seen, gone, appt("c", "2026-12-10", "no_show", { bookedAt: "2026-12-02T15:00:00Z" })])).toBe("no_next_visit");
    expect(reasonOf([seen, gone, appt("c", "2026-12-10", "no_show", { bookedAt: "2026-11-20T15:00:00Z" })])).toBe("cancelled");
  });
  it("a consultation whose treatment visit was missed names the missed visit", () => {
    expect(build([client("c")], [appt("c", "2026-12-01", "completed", { serviceId: "consult" }), appt("c", "2026-12-15", "no_show")]).followUp[0]).toMatchObject({ reason: "consultation", missedVisitDate: "2026-12-15" });
  });
  it("a missed visit before the last finished one is old news", () => {
    expect(build([client("c")], [appt("c", "2026-11-15", "no_show"), appt("c", "2026-12-01", "completed")]).followUp[0]!.missedVisitDate).toBeNull();
  });
});

it("asks for the client's own contact answer unless the studio is known to have cancelled", () => {
  const contact = (cancelledBy: string | null) => build([client("c")], [appt("c", "2026-12-10", "cancelled", { cancelledBy })]).followUp[0]!.contact;
  for (const by of ["client", null]) expect(contact(by)).toBe("unknown");
  for (const by of ["owner", "practitioner", "receptionist"]) expect(contact(by)).toBeNull();
});

describe("a client cancels, and the studio cancels another of their visits afterwards", () => {
  const seen = () => appt("c", "2026-11-30", "completed");
  const byClient = (over: Partial<FollowUpAppointment> = {}) => appt("c", "2026-12-28", "cancelled", { cancelledBy: "client", cancelledAt: "2026-12-20T15:00:00Z", ...over });
  const byStudio = () => appt("c", "2027-01-25", "cancelled", { cancelledBy: "owner", cancelledAt: "2026-12-20T18:00:00Z" });
  it("still asks for the client's answer, about the visit they cancelled", () => {
    const [mine, theirs] = [byClient(), byStudio()];
    expect(build([client("c")], [seen(), mine, theirs]).followUp[0]).toMatchObject({
      reason: "cancelled", cancelledVisitDate: "2027-01-25", sourceAppointmentId: theirs.id, contact: "unknown", contactAppointmentId: mine.id, contactVisitDate: "2026-12-28",
    });
  });
  it("asks about the last one the client cancelled", () => {
    const last = byClient({ cancelledAt: "2026-12-20T17:00:00Z", startsAt: "2026-12-30T15:00:00Z" });
    expect(build([client("c")], [seen(), byClient(), last, byStudio()]).followUp[0]!.contactAppointmentId).toBe(last.id);
  });
  it("does not go back to one a later visit answered, or one that was only moved", () => {
    for (const old of [byClient({ startsAt: "2026-11-20T15:00:00Z", cancelledAt: "2026-11-18T15:00:00Z" }), byClient({ moved: true })]) {
      expect(build([client("c")], [seen(), old, byStudio()]).followUp[0]).toMatchObject({ reason: "cancelled", contact: null, contactAppointmentId: null });
    }
  });
});

describe("nobody who is booked or resting is prompted", () => {
  it("a client with a confirmed visit ahead is on no list, whatever happened before", () => {
    expect(reasonOf([appt("c", "2026-12-10", "cancelled"), appt("c", "2027-01-05", "confirmed")])).toBeNull();
  });
  it("a visit booked for today keeps the client off the list all day, in the studio's own day", () => {
    expect(reasonOf([appt("c", "2026-11-01", "completed"), appt("c", TODAY, "confirmed", { startsAt: "2026-12-22T05:30:00Z" })])).toBeNull();
    expect(reasonOf([appt("c", "2026-11-01", "completed"), appt("c", TODAY, "confirmed", { startsAt: "2026-12-22T04:30:00Z" })])).toBe("no_next_visit");
  });
  it("a paused client is only on the paused list, booked or not", () => {
    const l = build([client("c", { pausedAt: "2026-12-01T12:00:00Z" })], [appt("c", "2026-06-01", "completed"), appt("c", "2027-02-01", "confirmed")]);
    expect(l.followUp).toEqual([]);
    expect(l.paused[0]).toMatchObject({ reason: "paused", eventDate: "2026-12-01", nextVisitDate: "2027-02-01" });
  });
  it("finished needs every plan closed and no visit after the last one closed", () => {
    const visit = appt("c", "2026-11-01", "completed");
    const closed = { clientId: "c", status: "closed", closedAt: "2026-11-05T12:00:00Z" };
    expect(reasonOf([visit], [closed])).toBe("finished");
    expect(reasonOf([visit], [closed, { clientId: "c", status: "active", closedAt: null }])).toBe("no_next_visit");
    expect(reasonOf([visit, appt("c", "2026-12-01", "completed")], [closed])).toBe("no_next_visit");
    expect(reasonOf([visit], [{ clientId: "c", status: "closed", closedAt: null }])).toBe("no_next_visit");
  });
});

describe("a client whose plan is closed", () => {
  const visit = appt("c", "2026-01-05", "completed");
  const closed = { clientId: "c", status: "closed", closedAt: "2026-01-06T12:00:00Z" };
  const later = (over: Partial<FollowUpAppointment>) => appt("c", "2026-12-28", "cancelled", { cancelledAt: "2026-12-20T15:00:00Z", ...over });
  it("is prompted for after booking again and cancelling", () => {
    expect(build([client("c")], [visit, later({ bookedAt: "2026-12-01T12:00:00Z" })], [closed]).followUp[0]).toMatchObject({ reason: "cancelled", cancelledVisitDate: "2026-12-28" });
  });
  it("stays finished when the visits left over from the plan are cancelled, or the new visit was only moved or missed", () => {
    expect(reasonOf([visit, later({ bookedAt: "2025-12-01T12:00:00Z" })], [closed])).toBe("finished");
    expect(reasonOf([visit, later({ bookedAt: "2026-12-01T12:00:00Z", moved: true }), appt("c", "2026-12-21", "no_show")], [closed])).toBe("finished");
  });
});

describe("what is not known is not claimed", () => {
  it("a past visit nobody closed out stops the overdue and consultation claims", () => {
    const row = build([client("c")], [appt("c", "2026-08-01", "completed"), appt("c", "2026-08-15", "completed"), appt("c", "2026-12-18", "confirmed")]).followUp[0]!;
    expect(row).toMatchObject({ reason: "no_next_visit", openVisitDate: "2026-12-18", lastVisitDate: "2026-08-15" });
    expect(reasonOf([appt("c", "2026-12-01", "completed", { serviceId: "consult" }), appt("c", "2026-12-18", "confirmed")])).toBe("no_next_visit");
  });
  it("a client never seen, or with only missed visits, is not listed", () => {
    expect(reasonOf([])).toBeNull();
    expect(reasonOf([appt("c", "2026-12-01", "no_show")])).toBeNull();
  });
  it("one visit gives no usual gap, never zero", () => {
    expect(build([client("c")], [appt("c", "2026-12-15", "completed")]).followUp[0]!.usualGapDays).toBeNull();
  });
});

it("lists the most recent first, then by name", () => {
  const l = build([client("b"), client("a"), client("z")], [appt("b", "2026-12-01", "completed"), appt("a", "2026-12-01", "completed"), appt("z", "2026-12-20", "completed")]);
  expect(l.followUp.map((r) => r.clientId)).toEqual(["z", "a", "b"]);
});

describe("later and dismiss", () => {
  const rows = (extra: FollowUpAppointment[] = []) => build([client("c")], [appt("c", "2026-12-01", "completed"), ...extra]).followUp;
  const split = (token: string, r = rows(), today = TODAY) => splitHidden(r, [{ itemKey: followUpKey("c"), instanceToken: token }], today);
  it("dismiss hides until the client visits or cancels again", () => {
    const token = dismissToken(rows()[0]!.stamp);
    expect(split(token).shown).toEqual([]);
    expect(split(token).hidden[0]!.hidden).toEqual({ until: null });
    expect(split(token, rows([appt("c", "2026-12-20", "cancelled")])).shown).toHaveLength(1);
    expect(split(token, rows([appt("c", "2026-12-21", "completed")])).shown).toHaveLength(1);
  });
  it("later hides until its day, and comes back on that day or on a new visit", () => {
    const token = laterToken("2027-01-05", rows()[0]!.stamp);
    expect(split(token, rows(), "2027-01-04").hidden[0]!.hidden).toEqual({ until: "2027-01-05" });
    expect(split(token, rows(), "2027-01-05").shown).toHaveLength(1);
    expect(split(token, rows([appt("c", "2026-12-20", "cancelled")])).shown).toHaveLength(1);
  });
  it("names only its own used-up keys for clearing, never one still hiding a client or a dashboard reminder", () => {
    const r = rows();
    const out = splitHidden(r, [
      { itemKey: followUpKey("c"), instanceToken: dismissToken(r[0]!.stamp) },
      { itemKey: followUpKey("rebooked"), instanceToken: dismissToken("v1c0") },
      { itemKey: "unpaid:a1", instanceToken: "c5000" },
    ], TODAY);
    expect(out.spentKeys).toEqual([followUpKey("rebooked")]);
  });
  it("tokens and keys fit the store's own shape", () => {
    for (const t of [dismissToken("v12c3"), laterToken("2027-01-05", "v12c3"), followUpKey("0b0e6c1e-0000-4000-8000-000000000000")]) expect(t).toMatch(/^[A-Za-z0-9:_.-]{1,200}$/);
    expect(isFollowUpStamp("v1c0")).toBe(true);
    for (const bad of ["", "v1", "v1c0.x", null, 3]) expect(isFollowUpStamp(bad)).toBe(false);
    expect(isLaterChoice("two_weeks")).toBe(true);
    for (const bad of ["toString", "", null]) expect(isLaterChoice(bad)).toBe(false);
  });
});
