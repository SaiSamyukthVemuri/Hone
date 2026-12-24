import { describe, expect, it } from "vitest";
import { attentionList, type AttentionInput } from "@/lib/admin/attention";
import { inDays, NOW, record, subscription } from "./fixtures";

const quiet: AttentionInput = {
  studios: [record()], held: [], invitationMail: new Map(), unsentEndings: [], alerts: { critical: 0, warning: 0 }, stuckPayments: 0,
  scheduler: { status: "healthy", lastSuccessAt: inDays(0) }, demoRequests: 0, failedLeadAlerts: 0, leadEmailsOff: false, textingRequests: 0,
};
const list = (over: Partial<AttentionInput>) => attentionList({ ...quiet, ...over }, NOW);
const told = (over: Partial<AttentionInput>) => list(over).map((a) => [a.tone, a.title, ...a.facts.map((f) => f.text)]);
const waiting = (over = {}) => record({ joined: false, invite: "pending", invitedUntil: inDays(9), lifecycle: { key: "invited", stopsAt: null }, ...over });

describe("attentionList", () => {
  it("is empty on a quiet day", () => expect(list({})).toEqual([]));

  it("puts what is urgent first", () => {
    const all = list({
      demoRequests: 2, failedLeadAlerts: 1, alerts: { critical: 1, warning: 3 }, stuckPayments: 1,
      held: [{ id: "h", heldAt: inDays(-1), reason: "ambiguous_studio", plan: "solo", studioName: "Held studio", ownerEmail: "o@example.test", targetStudioId: null, customer: "cus_2", subscription: "sub_2" }],
    });
    expect(all.map((a) => a.title)).toEqual([
      "Held studio", "1 client payment without an answer", "1 critical alert", "3 warnings", "1 email about a new lead failed", "2 demo requests to answer",
    ]);
    expect(all.map((a) => a.href)).toEqual(["/admin/subscriptions#held", "/admin/payments/manual-review", "/admin/ops-alerts", "/admin/ops-alerts", "/admin/leads#lead-alerts", "/admin/leads#demo-requests"]);
  });

  it("a failed payment says when new bookings stop, and is urgent once they did", () => {
    const paying = (over: Parameters<typeof subscription>[0]) => ({ studios: [record({ subscription: subscription(over) })] });
    const [late] = list(paying({ status: "past_due", unpaidSince: inDays(-3) }));
    expect(late).toMatchObject({ tone: "warning", href: "/admin/studios/s1", facts: [{ text: "Payment failed", at: inDays(-3) }, { text: "New bookings stop", at: inDays(4) }] });
    expect(told(paying({ status: "paused", unpaidSince: inDays(-8) }))).toEqual([["danger", "Example studio", "Payment failed", "New bookings stopped"]]);
    expect(list(paying({ status: "paused", unpaidSince: inDays(-8), decides: false }))).toEqual([]);
    expect(list({ studios: [record({ subscription: "unknown" })] })).toEqual([]);
  });

  it("an invitation that did not arrive, runs out or ended without an answer", () => {
    const mail = (state: "bounced" | "uncertain" | "delivered") => ({ studios: [waiting()], invitationMail: new Map([["s1", state]]) });
    expect(told(mail("bounced"))).toEqual([["danger", "Example studio", "The invitation email bounced"]]);
    expect(told(mail("uncertain"))).toEqual([["warning", "Example studio", "The invitation email may not have arrived"]]);
    expect(told(mail("delivered"))).toEqual([]);
    expect(told({ studios: [waiting({ invitedUntil: inDays(2) })] })).toEqual([["warning", "Example studio", "Not accepted yet, invitation ends"]]);
    const lapsed = (days: number) => ({ studios: [waiting({ invite: "expired", invitedUntil: null, invitationEndedAt: inDays(-days) })] });
    expect(told(lapsed(2))).toEqual([["warning", "Example studio", "Invitation ended without an answer"]]);
    expect(told(lapsed(60))).toEqual([]);
    expect(told({ studios: [record({ invitationEndedAt: inDays(-2) })] })).toEqual([]);
  });

  it("access that ends within two weeks, and a notice that was not sent", () => {
    const ending = (days: number) => ({ studios: [record({ lifecycle: { key: "ending", stopsAt: inDays(days) } })] });
    expect(told(ending(14))).toEqual([["warning", "Example studio", "Access ends"]]);
    expect(told(ending(60))).toEqual([]);
    expect(told({ unsentEndings: ["s1"] })).toEqual([["warning", "Example studio", "The notice that access ends was not sent"]]);
  });

  it("access that ended stays listed for two weeks", () => {
    const ended = (days: number) => ({ studios: [record({ lifecycle: { key: "ended", stopsAt: inDays(-days) } })] });
    expect(told(ended(1))).toEqual([["warning", "Example studio", "Access ended, new bookings stopped"]]);
    expect(told(ended(14))).toHaveLength(1);
    expect(told(ended(15))).toEqual([]);
  });

  it("emails about new leads that are not being sent", () => {
    expect(list({ leadEmailsOff: true })).toMatchObject([{ tone: "warning", title: "Emails about new leads are not being sent", href: "/admin/leads#lead-alerts" }]);
  });

  it("studios that wait for texting", () => expect(told({ textingRequests: 2 })).toEqual([["info", "2 studios wait for texting"]]));

  it("reminders: late is a warning, stopped is urgent", () => {
    expect(told({ scheduler: { status: "degraded", lastSuccessAt: inDays(0) } })).toEqual([["warning", "Reminders go out late", "Last run"]]);
    expect(told({ scheduler: { status: "missing", lastSuccessAt: null } })).toEqual([["danger", "Reminders may not go out", "No run recorded"]]);
  });
});
