import { describe, expect, it } from "vitest";
import { acquisitionChannels, channelEconomics } from "@/lib/business-analytics/review/cohorts";

const visit = (date: string, clientId = "a", keptCents: number | null = 4000, source = "google") =>
  ({ clientId, date, source, keptCents });

describe("first completed visit in Hone", () => {
  const visits = [
    visit("2025-12-31","prior"), visit("2026-01-01","prior"), visit("2026-01-01"),
    visit("2026-01-01","a",1000,"instagram"), visit("2026-01-02","b",0),
    visit("2026-01-30","a",3000,""), visit("2026-01-31","a",1200),
    visit("2026-02-01","b",5000), visit("2026-02-28","a",null),
  ];
  const google = acquisitionChannels(visits, "2026-01", "2027-02-01")[0];
  it("keeps first source, excludes earlier clients and counts a distinct return day once", () => {
    expect(google.clients).toBe(2);
    expect(google.windows[0]).toEqual({ days: 30, observed: 2, returned: 1, totalCents: 8000 });
    expect(google.windows[1]).toEqual({ days: 60, observed: 2, returned: 2, totalCents: null });
  });
  it("counts the first day, excludes day 31, and suppresses total spend comparisons until all clients mature", () => {
    const partial = acquisitionChannels(visits.slice(0,6), "2026-01", "2026-01-31")[0];
    expect(channelEconomics(partial, 30, "10.00")).toMatchObject({ observed: 1, perClient: 8000, acquisitionCost: 500, afterSpend: null });
    expect(partial.windows[1]).toMatchObject({observed: 0, totalCents: null});
  });
  it("keeps missing answers separate and omits client identifiers", () => {
    const rows = acquisitionChannels([visit("2024-02-29","client-x",1,""), visit("2024-03-01","client-y",9,"old")],"2024-02","2025-02-28");
    expect(rows.find(c => c.source === "not_recorded")?.windows.at(-1)).toMatchObject({ observed: 1, totalCents: 1 });
    expect(JSON.stringify(rows)).not.toContain("client-x");
  });
  it("distinguishes no spend, zero cost, a loss and an empty channel", () => {
    expect(channelEconomics(google, 30, "")).toMatchObject({ afterSpend: null, invalid: false });
    expect(channelEconomics(google, 30, "0")).toMatchObject({ afterSpend: 8000, returnPercent: null });
    expect(channelEconomics(google, 30, "100.50")).toMatchObject({ afterSpend: -2050, returnPercent: -20, acquisitionCost: 5025 });
    const empty = acquisitionChannels([], "2026-01", "2027-01-05")[0];
    expect(channelEconomics(empty, 90, "25")).toMatchObject({ afterSpend: -2500, acquisitionCost: null, returnPercent: -100 });
    for (const input of ["1e3","0.001","-1","Infinity","1,000","9999999999"]) {
      expect(channelEconomics(google, 30, input)).toMatchObject({ invalid: true, afterSpend: null });
    }
  });
});
