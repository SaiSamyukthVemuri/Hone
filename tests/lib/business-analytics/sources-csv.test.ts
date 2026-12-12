import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { buildOverview, type OverviewInput } from "@/lib/business-analytics/overview-model";
import { resolvePeriod } from "@/lib/business-analytics/period";
import { SOURCES_CSV_COLUMNS, sourcesCsv, sourcesCsvFileName } from "@/lib/business-analytics/sources-csv";

const period = (() => {
  const r = resolvePeriod({ kind: "custom", today: "2026-11-30", from: "2026-11-01", to: "2026-11-30" });
  if (!r.ok) throw new Error(r.error);
  return r.period;
})();
const appt = (id: string, clientId: string, startsAt: string, status = "completed") => ({ id, clientId, startsAt, status, practitionerId: "pr-1", serviceId: null, durationMinutes: 60 });
const appointments = [appt("a1", "c1", "2026-11-05T15:00:00Z"), appt("a2", "c2", "2026-11-06T15:00:00Z"), appt("a3", "c3", "2026-11-07T15:00:00Z")];
const settle = (appointmentId: string, amountCents: number) => ({ appointmentId, method: "paid_cash", amountCents, currency: "cad", quotedAmountCents: amountCents });
const input = (over: Partial<OverviewInput> = {}): OverviewInput => ({
  timezone: "America/Toronto", currency: "cad", nowIso: "2026-11-30T20:00:00Z", period, filter: { kind: "all" },
  current: { ok: true, value: { appointments, money: { ok: true, value: { cardRows: [], settlementRows: [settle("a1", 12345), settle("a2", 5000), settle("a3", 700)], legacyFeeRows: [] } } } },
  comparison: { ok: false, reason: "read_failed" }, history: { ok: true, value: { appointments: [] } }, followThrough: { ok: true, value: { past: [], future: [] } },
  practitioners: [{ id: "pr-1", displayName: "Ada Example", active: true }], classesRead: ["recorded_at_visit"], names: { ok: false },
  sources: { ok: true, value: new Map([["a1", "google"], ["a2", "=HYPERLINK(\"http://evil.example\",\"x\")"], ["a3", null]]) },
  ...over,
});
const lines = (csv: string) => csv.replace(/^﻿/, "").trimEnd().split("\n");

describe("HON-222: the Sources CSV", () => {
  const csv = sourcesCsv(buildOverview(input()), { preparedOn: "2026-11-30" });
  it("starts with the BOM, names the period, and holds the same table as the screen with a total", () => {
    expect(csv.startsWith("﻿")).toBe(true);
    const l = lines(csv);
    expect(l.filter((x) => x.startsWith("Period,"))).toHaveLength(1);
    expect(l).toContain("Prepared on,2026-11-30");
    expect(l).toContain("Time zone,America/Toronto");
    const header = l.indexOf(SOURCES_CSV_COLUMNS.join(","));
    expect(header).toBeGreaterThan(0);
    expect(l.slice(header + 1)).toEqual([
      "Google,1,1,123.45,CAD",
      "Instagram,0,0,0.00,CAD",
      "Friend or referral,0,0,0.00,CAD",
      "Existing client,0,0,0.00,CAD",
      "Studio website,0,0,0.00,CAD",
      "Other,1,1,50.00,CAD",
      "Prefer not to say,0,0,0.00,CAD",
      "Not recorded,1,1,7.00,CAD",
      "Total,3,3,180.45,CAD",
    ]);
  });
  it("never writes a stored source as typed, and every text cell is guarded against formulas", () => {
    expect(csv).not.toContain("HYPERLINK");
    expect(csv).not.toContain("evil.example");
    for (const line of lines(csv)) expect(line, line).not.toMatch(/(^|,)[=+@\t\r]/);
  });
  it("names no client, appointment or team member", () => {
    for (const secret of ["c1", "a1", "pr-1", "Ada"]) expect(csv, secret).not.toMatch(new RegExp(`(^|[^A-Za-z0-9])${secret}([^A-Za-z0-9]|$)`));
  });
  it("an unavailable column says so instead of printing zero", () => {
    const noMoney = sourcesCsv(buildOverview(input({ currency: null })), { preparedOn: "2026-11-30" });
    expect(noMoney).toContain("Collected,Unavailable: The studio's payment currency is not set.");
    expect(noMoney).toContain("Google,1,1,Not available,");
    const failed = sourcesCsv(buildOverview(input({ sources: { ok: false, reason: "read_failed" } })), { preparedOn: "2026-11-30" });
    expect(failed).toContain("Table,Unavailable: This figure could not be read right now.");
    expect(failed).not.toContain(SOURCES_CSV_COLUMNS.join(","));
  });
  it("the file is named for the period only", () => {
    expect(sourcesCsvFileName({ startLocal: "2026-11-01", lastLocal: "2026-11-30" })).toBe("analytics-sources-2026-11-01-to-2026-11-30.csv");
  });
});
