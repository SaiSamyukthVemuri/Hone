import { describe, expect, it } from "vitest";
import type { MoneyRows } from "@/lib/finance/statement-money-read";
import { analysisMonths, reviewHistory, reviewScope } from "@/lib/business-analytics/review/history";
import { reviewReport, visitAmounts } from "@/lib/business-analytics/review/report";

const tz = "America/Toronto";
const now = new Date("2026-12-25T17:00:00Z");
const today = "2026-12-25";
const months = analysisMonths("2026-11", today)!;
const row = (id: string, startsAt: string, clientId = "a", status = "completed") => ({
  id, clientId, startsAt, status, durationMinutes: 30, practitionerId: "p", serviceId: "s",
});
const payment = (appointmentId: string, amountCents: number, method = "paid_cash") =>
  ({ appointmentId, method, amountCents, quotedAmountCents: null, currency: "cad" });
const money = (...settlementRows: MoneyRows["settlementRows"]): MoneyRows => ({ settlementRows, cardRows: [], legacyFeeRows: [] });

describe("monthly studio review", () => {
  it("requires complete local months across year boundaries", () => {
    expect(analysisMonths("2026-02", today)?.[0]).toBe("2025-08");
    for (const m of ["2026-12", "2027-01", "2026-00", "bad"]) expect(analysisMonths(m,today)).toBeNull();
  });
  it("flags duplicate times without guessing which payment to drop and refuses invalid records", () => {
    const a = row("a", "2026-12-02T20:00:00Z");
    const b = { ...a, id: "b", durationMinutes: null, serviceId: null };
    expect(reviewHistory([a,b],tz,today)?.quality).toMatchObject({overlaps: 1, missingDuration: 1, missingService: 1});
    for (const other of [a, {...b,clientId:""}, {...b,startsAt:"bad"}, {...b,status:"draft"}, {...b,startsAt:now.toISOString()}]) {
      expect(reviewHistory([a,other],tz,today)).toBeNull();
    }
  });
  it("uses first local completion, keeps future returns in the acquired channel, nets split refunds and omits unrelated rows", () => {
    const history = reviewHistory([
      row("old","2026-01-01T12:00:00Z","prior"),
      row("cancel","2026-11-01T15:00:00Z","a","cancelled"),
      row("existing","2026-11-02T02:15:00Z","prior"),
      row("one","2026-11-02T17:00:00Z"),
      row("two","2026-12-01T03:15:00Z"),
      row("three","2026-12-02T04:15:00Z"),
      row("other","2026-12-04T12:00:00Z","x"),
    ],tz,today)!;
    const scope = reviewScope(history.visits, months);
    expect(scope.sourceIds).toEqual(["one"]);
    expect(scope.relevant.map(v => v.id)).toEqual(["cancel","existing","one","two","three"]);
    const amounts = visitAmounts(scope.relevant, money(payment("one",10000), payment("one",2500,"partial_refund"),
      payment("two",1000), payment("existing",999), payment("three",500)), "cad", tz, now);
    const r = reviewReport(months,today,scope,new Map([["one","instagram"]]),amounts);
    expect(r.uncertainMoney).toBe(0);
    expect(r.channels?.find(c=>c.source==="instagram")?.windows[0]).toEqual({ days:30,observed:1,returned:1,totalCents:9000 });
    expect(reviewReport(months,today,scope,new Map(),amounts).channels).toBeNull();
    expect(reviewReport(months,today,scope,null,null).uncertainMoney).toBeNull();
    expect(visitAmounts(scope.relevant,money(payment("unrelated",100)), "cad",tz,now)).toBeNull();
  });
  it("reports unknowns instead of counting a missing payment or wrong currency as zero", () => {
    const scope = reviewScope(reviewHistory([row("a","2026-11-02T15:00:00Z")],tz,today)!.visits,months);
    for (const evidence of [money(), money({...payment("a", 1200),currency:"usd"}), money(payment("a",1200,"refund_in_flight"))]) {
      const amounts = visitAmounts(scope.relevant,evidence,"cad",tz,now);
      const report = reviewReport(months,today,scope,new Map([["a",null]]),amounts);
      expect(report).toMatchObject({ uncertainMoney:1, missingSource:1 });
      expect(report.channels?.at(-1)?.windows[0]).toMatchObject({observed:1,totalCents:null});
    }
  });
  it("counts a confirmed full card refund even when the outstanding debt is undecided", () => {
    const history = reviewHistory([row("a","2026-11-02T15:00:00Z")], tz, today)!;
    const ledger = money();
    ledger.cardRows.push({
      appointmentId:"a", chargeReason:"session_payment", status:"succeeded", amountCents:8000, currency:"cad",
      refundStatus:"succeeded", refundAmountCents:8000, providerRefundStatus:"succeeded", stripeRefundId:null,
      cumulativeFullRefundVerified:false, stripeLivemode:true,
    });
    expect(visitAmounts(history.visits,ledger,"cad",tz,now)?.get("a")).toEqual({kept:0, net:0, refunds:8000});
  });
  it("reads only the first 365 days of a client's later payment history", () => {
    const history = reviewHistory([
      row("first","2025-01-01T15:00:00Z"), row("last","2025-12-31T15:00:00Z"), row("outside","2026-01-01T15:00:00Z"),
    ],tz,today)!;
    expect(reviewScope(history.visits,analysisMonths("2025-01",today)!).relevant.map(v => v.id)).toEqual(["first","last"]);
  });
  it("detects a refund surge using complete monthly evidence, preserving booking counts when a read fails", () => {
    const rows = months.flatMap(m => Array.from({length:12},(_,i) => row(m+i,m+"-"+String(i+1).padStart(2,"0")+"T12:00:00Z",m+i)));
    const scope = reviewScope(reviewHistory(rows,tz,today)!.visits,months);
    const ledger = money(...rows.map(r=>payment(r.id,20000)), payment("2026-110",10000,"partial_refund"));
    const amounts = visitAmounts(scope.relevant,ledger,"cad",tz,now);
    const report = reviewReport(months,today,scope,null,amounts);
    expect(report.changes.find(c=>c.key==="refunds")).toMatchObject({state:"high",actual:10000});
    expect(report.changes.find(c=>c.key==="collections")?.actual).toBe(230000);
    expect(reviewReport(months,today,scope,null,null).changes.map(c=>c.state)).toEqual(["usual","usual","unavailable","unavailable"]);
  });
});
