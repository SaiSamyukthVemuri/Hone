import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { forecastSnapshot } from "@/lib/business-analytics/review/forecast";
import { loadMonthlyReview } from "@/lib/business-analytics/server/monthly-review";
import { compareFiles } from "@/app/(app)/financials/analytics/review/actions";
import MonthlyReview from "@/app/(app)/financials/analytics/review/page";

const forecast = vi.hoisted(() => vi.fn(async () => ({ ok: false })));
vi.mock("@/lib/business-analytics/server/service-forecast", () => ({ loadServiceForecast: forecast }));
const db = vi.hoisted(() => ({
  onMoney: null as null | (() => void),
  currency: true, role: "owner", active: true, studio: "studio-a", count: 1, reads: 0, ids: [] as string[], failMoney: false, failSource: false,
  visits: [] as Array<{id:string; clientId:string; startsAt:string; serviceId:string; durationMinutes:number; status:string}>,
}));
vi.mock("@/lib/supabase/queries", () => {
  const identity = async () => ({
    practitioner: { studio_id: db.studio, role: db.role, active: db.active },
    studio: { id: "studio-a", timezone: "America/Toronto" },
  });
  return { requirePractitionerWithStudio: identity, getCurrentPractitionerWithStudio: identity };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    db.reads++;
    return { from: () => ({ select: () => ({ eq: (_:string, id:string) => {
      db.ids.push(id);
      return { lt: () => ({ count:db.count, error:null }) };
    } }) }) };
  },
}));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async (id: string) => { db.ids.push(id); return { ok:db.currency, jurisdiction:{currency:"cad"} }; },
}));
vi.mock("@/lib/finance/statement-money-read", () => ({
  readAppointmentsKeyset: async (_: unknown, id: string) => { db.ids.push(id); return {ok:true,rows:db.visits}; },
  readMoneyForAppointments: async (_:unknown,id:string, ids:string[]) => {
    db.ids.push(id);
    db.onMoney?.();
    if (db.failMoney) throw new Error("private database error");
    return {ok:true,cardRows:[],legacyFeeRows:[],settlementRows:ids.map(appointmentId=>({
      appointmentId,method:"paid_cash",amountCents:3000,currency:"cad",quotedAmountCents:3000,
    }))};
  },
}));
vi.mock("@/lib/business-analytics/server/referral-sources-read", () => ({
  readReferralSources: async (_:unknown,id:string, ids:string[]) => {
    db.ids.push(id);
    return db.failSource ? {ok:false} : {ok:true,value:new Map(ids.map(key=>[key,"google"]))};
  },
}));
const owner = { practitioner: {studio_id:"studio-a",role:"owner",active:true}, studio:{id:"studio-a",timezone:"America/Toronto"} };
const now = new Date("2026-03-03T20:00:00Z");
const page = async () => renderToStaticMarkup(await MonthlyReview({searchParams:Promise.resolve({month:"2025-02",studioId:"studio-b"})}));
const file = (studioId = "studio-a") => JSON.stringify(forecastSnapshot({
  issuedOn:"2025-02-01", studioId, currency:"cad", prices:new Map([["s",2000]]),
  scenarios: ([30,90] as const).map(days=>({days,minutes:{low:10,typical:20,high:30},value:{low:1000,typical:3000,high:4000}})),
}));
beforeEach(() => forecast.mockClear());
beforeEach(() => Object.assign(db,{onMoney:null,currency:true,role:"owner",active:true,studio:"studio-a",reads:0,count:1,ids:[],failMoney:false,failSource:false,
  visits:[{id:"appointment-private",clientId:"client-private",startsAt:"2025-02-02T12:00:00Z",serviceId:"s",durationMinutes:25,status:"completed"}]}));

describe("monthly review in the owner session", () => {
  it("starts the requested forecast alongside the money read once owner and visit checks pass", async () => {
    let concurrent = false;
    db.onMoney = () => { concurrent = forecast.mock.calls.length === 1; };
    const html = renderToStaticMarkup(await MonthlyReview({ searchParams: Promise.resolve({ month: "2025-02", forecast: "1" }) }));
    expect(concurrent).toBe(true);
    expect(forecast).toHaveBeenCalledExactlyOnceWith(owner.practitioner, owner.studio, expect.any(Date), "cad");
    expect(html).toContain("$30.00");
  });
  it("skips the projection for ordinary reads, mismatched owners, unknown currency, overlaps and incomplete history", async () => {
    await page();
    const request = () => MonthlyReview({ searchParams: Promise.resolve({ month: "2025-02", forecast: "1" }) });
    db.studio = "other";
    await request();
    db.studio = "studio-a";
    db.currency = false;
    await request();
    db.currency = true;
    db.count = 2;
    await request();
    db.visits.push({ ...db.visits[0], id: "different" });
    await request();
    expect(forecast).not.toHaveBeenCalled();
  });
  it("blocks unauthorized page and action reads before fetching records", async () => {
    for (const patch of [{role:"receptionist"},{role:"practitioner"},{role:"owner",active:false},{active:true,studio:"studio-b"}]) {
      Object.assign(db,patch);
      expect(await page()).not.toContain("Forecast accuracy");
      expect(await compareFiles(file())).toBeNull();
    }
    expect(db.reads).toBe(0);
  });
  it("renders only aggregates and ignores the submitted studio", async () => {
    const html = await page();
    expect(db.reads).toBe(1);
    expect(new Set(db.ids)).toEqual(new Set(["studio-a"]));
    expect(html).toContain("Google");
    expect(html).toContain("$30.00");
    expect(html).toContain("Forecast accuracy");
    expect(html).not.toMatch(/client-private|appointment-private|studio-[ab]/);
  });
  it("withholds incomplete reads, refuses duplicates and reports overlapping appointments", async () => {
    db.count = 2;
    expect(await page()).toContain("complete appointment history");
    expect(await compareFiles(file())).toBeNull();
    db.visits.push({...db.visits[0]});
    expect(await page()).toContain("complete appointment history");
    db.visits[1].id = "other";
    expect(await page()).toContain("withheld");
    expect(await compareFiles(file())).toBeNull();
  });
  it("leaves other measures readable when money or attribution is unknown", async () => {
    db.failMoney = true;
    const html = await page();
    expect(html).toContain("Google");
    expect(html).not.toMatch(/private database error|\$0\.00/);
    db.failSource = true;
    expect(await page()).toContain("Source history could not be verified");
    expect(await loadMonthlyReview(owner,["2026-01"],now)).toBeNull();
    expect((await loadMonthlyReview(owner,undefined,now))?.month).toBe("2026-02");
  });
  it("keeps return counts and suppresses cost controls when currency is unknown", async () => {
    db.currency = false;
    const html = await page();
    expect(html).toContain("Google");
    expect(html).toContain("Currency unavailable");
    expect(html).not.toMatch(/Channel spend|Forecast accuracy|\$[0-9]/);
  });
  it("scores against the service price on file and rejects invalid, duplicate and wrong-studio files", async () => {
    expect(await compareFiles("broken")).toBeNull();
    expect(await compareFiles("x".repeat(500001))).toBeNull();
    expect(db.reads).toBe(0);
    expect((await compareFiles(file()))?.scores[0]).toMatchObject({ value:{actual:2000}, minutes:{actual:25} });
    expect(await compareFiles(file("studio-b"))).toBeNull();
    expect(await compareFiles("["+file()+","+file()+"]")).toBeNull();
  });
});
