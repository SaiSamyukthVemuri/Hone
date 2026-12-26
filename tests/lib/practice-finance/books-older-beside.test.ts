import { beforeEach, expect, it, vi } from "vitest";
import { CHICAGO, HALIFAX, KIT_STUDIO, dayBefore, decemberWithRefunds, instant, kitDatabase, studioKit, type Region, type Rows } from "../finance/fixtures/studio-kit";

const h = vi.hoisted(() => ({ rows: {} as Rows, region: null as unknown as Region, t: { queries: 0, running: 0, peak: 0 } }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => kitDatabase(() => h.rows, h.t) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => kitDatabase(() => h.rows, h.t) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: h.region.country, currency: h.region.currency } }) }));

import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { withOlder } from "@/lib/practice-finance/older-books";
import { loadPracticeFinance, readActivity, readRevenueBook } from "@/lib/practice-finance/repository";

const TODAY = "2027-05-20";
const whoIn = (region: Region) => ({ practitioner: { id: "prac-a", role: "owner" }, studio: { id: KIT_STUDIO, name: "Synthetic", timezone: region.timezone } }) as never;
const load = async (region: Region, db: unknown) => {
  const r = await loadPracticeFinance(whoIn(region), { country: region.country, currency: region.currency.toUpperCase() }, 12, db as never);
  if (r.access !== "granted" || !r.ok) throw new Error("not loaded");
  return r.data;
};
const start = (region: Region, rows: Rows) => { h.region = region; h.rows = rows; vi.useFakeTimers({ now: instant(TODAY + " 14:00", region.timezone), toFake: ["Date"] }); };

beforeEach(() => { Object.assign(h.t, { queries: 0, running: 0, peak: 0 }); });

it.each([["Canada, with tax", HALIFAX], ["the US, without tax", CHICAGO]])("reads the same money, visits, charts and fees as one after the other: %s", async (_name, region) => {
  const k = decemberWithRefunds(region);
  for (let n = 0; n < 240; n += 1) {
    const id = "spread" + n;
    k.visit(id, dayBefore(TODAY, n * 3) + " 13:00", n % 2 ? "s30" : "s60");
    k.settle(id, "paid_cash", 6000 + n);
  }
  k.rows.electrolysis_entries = k.rows.sessions!.map((s, n) => ({ id: "en-" + n, session_id: s.id, deleted_at: null, mode: ["thermo", "blend", "galv"][n % 3], apilus_modality: null }));
  start(region, k.rows);
  const db = kitDatabase(() => h.rows, h.t);
  const data = await load(region, db);
  const older = await data.older!;

  const revenue = await readRevenueBook(whoIn(region), region.currency.toUpperCase(), data.loadingMonths!, db as never);
  const activity = await readActivity(db as never, KIT_STUDIO, region.timezone, "2025-06-01", { "prac-a": "Mara", "prac-b": "Teo" });
  expect(older).toEqual({ revenue, activity });

  if (older.activity.status !== "available") throw new Error("no activity");
  expect(older.activity.appointments.some((a) => a.treatments.length > 0)).toBe(true);
  expect(older.activity.appointments.filter((a) => a.feeChargedCents > 0).map((a) => a.feeChargedCents).sort()).toEqual([4000, 5000]);
  const whole = withOlder(data, older);
  const year = buildProfitAndLoss({ currency: region.currency.toUpperCase(), period: { start: "2026-01-01", end: "2026-12-31" }, revenue: whole.revenue, expenses: [] });
  if (!year.ok) throw new Error("no year");
  expect(year.total.refundsCents).toBeGreaterThan(0);
});

it("starts the appointments while the older months are still being read", async () => {
  const k = studioKit(CHICAGO);
  for (let n = 0; n < 240; n += 1) { k.visit("v" + n, dayBefore(TODAY, n * 3) + " 13:00"); k.settle("v" + n, "paid_cash", 6500); }
  start(CHICAGO, k.rows);
  const seen: string[] = [];
  const db = kitDatabase(() => h.rows, h.t) as { from: (table: string) => { select: (columns: string, options?: unknown) => unknown } };
  const watched = { from: (table: string) => { const q = db.from(table), select = q.select; q.select = (columns, options) => { seen.push(columns.includes("cancelled_at") && columns.includes("created_at") ? "activity" : columns.includes("tax_settings_id") ? "month" : table); return select(columns, options); }; return q; } };
  const data = await load(CHICAGO, watched);
  seen.length = 0;
  await data.older;
  expect(seen.filter((s) => s === "month").length).toBeGreaterThan(20);
  expect(seen.indexOf("activity")).toBeLessThan(seen.indexOf("month"));
});

it("asks the database for at most 60 things at once for a busy studio", async () => {
  const k = studioKit(CHICAGO);
  for (let n = 0; n < 2400; n += 1) { const id = "v" + n; k.visit(id, dayBefore(TODAY, Math.floor(n / 4)) + " " + String(8 + (n % 4) * 2).padStart(2, "0") + ":10", "s30"); k.settle(id, "paid_cash", 6500); }
  start(CHICAGO, k.rows);
  const data = await load(CHICAGO, kitDatabase(() => h.rows, h.t));
  h.t.peak = 0;
  await data.older;
  expect(h.t.peak).toBeLessThanOrEqual(60);
});
