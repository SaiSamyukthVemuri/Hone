import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
const db = vi.hoisted(() => ({ client: null as unknown, opened: 0, range: vi.fn(), jurisdiction: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    db.opened += 1;
    return db.client;
  },
}));
vi.mock("@/lib/booking/queries", () => ({ getAppointmentsForRange: db.range }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: db.jurisdiction }));

import { loadOverview } from "@/lib/business-analytics/server/overview-read";
import { bookedTile, changeBp, loadBookedTile, loadNoNextBookingTile, loadPeriodTiles } from "@/lib/dashboard/tile-figures";
import { NOW, STUDIO, studio, studioClient, synthetic } from "../business-analytics/helpers-synthetic-studio";

const owner = { id: "pr-1", role: "owner" };
const practitioner = { id: "pr-2", role: "practitioner" };
const data = synthetic();
let log: { appointmentReads: number; appointmentPages: number };

beforeEach(() => {
  const made = studioClient(data);
  db.client = made.client;
  log = made.log;
  db.opened = 0;
  db.range.mockReset().mockResolvedValue([]);
  db.jurisdiction.mockReset().mockResolvedValue({ ok: true, jurisdiction: { currency: "cad" } });
});

const analytics = async (href: string) => {
  const raw = Object.fromEntries(new URL(href, "https://hone.test").searchParams);
  const read = await loadOverview(owner, studio, "cad", raw, { strict: false }, NOW, studioClient(data).client as SupabaseClient);
  if (read.access !== "granted" || !read.ok) throw new Error("the Analytics page could not be read");
  return read;
};

describe("owner tiles show the figure of the page they open", () => {
  it("collected, completed visits, their change and their lines equal Analytics at the tile's own link", async () => {
    const tiles = (await loadPeriodTiles(owner, studio, NOW))!;
    const { view, notices } = await analytics(tiles.collectedHref);
    expect(notices).toEqual([]);
    if (!view.collected.available || !view.completedVisits.available || !view.series.available) throw new Error("not available");
    expect(tiles.collected!.value).toBeGreaterThan(0);
    expect(tiles.collected).toEqual({ value: view.collected.value.headlineCents, changeBp: changeBp(view.collected.value.change), days: view.series.value.points.map((p) => p.collectedCents) });
    expect(tiles.visits).toEqual({ value: view.completedVisits.value.count, changeBp: changeBp(view.completedVisits.value.change), days: view.series.value.points.map((p) => p.completedVisits) });
    expect(tiles.collected!.days).toHaveLength(30);
    expect(new URL(tiles.visitsHref, "https://hone.test").searchParams.get("series")).toBe("visits");
  });

  it("clients with no next booking equals the Analytics count", async () => {
    const { view } = await analytics("/financials/analytics");
    if (!view.noNextBooking.available) throw new Error("not available");
    expect(view.noNextBooking.value.count).toBeGreaterThan(0);
    expect(await loadNoNextBookingTile(owner, studio, NOW)).toBe(view.noNextBooking.value.count);
  });

  it("the period tiles never read the studio's whole history", async () => {
    await loadPeriodTiles(owner, studio, NOW);
    expect(log.appointmentReads).toBe(2);
  });

  it("a failed read is null, never zero", async () => {
    db.client = studioClient(data, 1).client;
    expect((await loadPeriodTiles(owner, studio, NOW))?.collected ?? null).toBeNull();
    db.client = studioClient(data, 1).client;
    expect(await loadNoNextBookingTile(owner, studio, NOW)).toBeNull();
  });

  it("an unknown currency leaves collected unavailable and visits readable", async () => {
    db.jurisdiction.mockResolvedValue({ ok: false });
    const tiles = (await loadPeriodTiles(owner, studio, NOW))!;
    expect(tiles.collected).toBeNull();
    expect(tiles.visits!.value).toBeGreaterThan(0);
  });
});

describe("a practitioner never causes a studio money or studio total read", () => {
  it.each(["practitioner", "assistant", ""])("role %j is refused before any read", async (role) => {
    expect(await loadPeriodTiles({ role }, studio, NOW)).toBeNull();
    expect(await loadNoNextBookingTile({ role }, studio, NOW)).toBeNull();
    expect(db.opened).toBe(0);
    expect(db.jurisdiction).not.toHaveBeenCalled();
    expect(log).toEqual({ appointmentReads: 0, appointmentPages: 0 });
  });
});

const appointment = (id: string, starts_at: string, ends_at: string, practitioner_id: string, status = "confirmed") => ({ id, starts_at, ends_at, practitioner_id, status });

describe("booked time, next 7 days", () => {
  const args = { today: "2026-11-19", timezone: studio.timezone, viewerId: "pr-1" };
  const rows = [
    appointment("a", "2026-11-19T15:00:00Z", "2026-11-19T16:00:00Z", "pr-1"),
    appointment("b", "2026-11-19T15:00:00Z", "2026-11-19T15:30:00Z", "pr-2"),
    appointment("c", "2026-11-21T04:30:00Z", "2026-11-21T05:30:00Z", "pr-1"),
    appointment("d", "2026-11-26T15:00:00Z", "2026-11-26T16:00:00Z", "pr-1"),
    appointment("e", "2026-11-22T15:00:00Z", "2026-11-22T16:00:00Z", "pr-1", "cancelled"),
  ];

  it("counts seven studio days, splits a visit that crosses midnight and leaves out cancelled and later visits", () => {
    const tile = bookedTile({ ...args, appointments: rows, scope: "everyone" });
    expect(tile.minutes).toBe(150);
    expect(tile.days.map((d) => d.minutes)).toEqual([90, 30, 30, 0, 0, 0, 0]);
  });

  it("Mine counts the viewer's own bookings", () => {
    expect(bookedTile({ ...args, appointments: rows, scope: "mine" }).minutes).toBe(120);
  });

  it("a practitioner who asks for Everyone still gets their own bookings", async () => {
    db.range.mockResolvedValue(rows);
    expect((await loadBookedTile(practitioner, studio, "everyone", NOW)).minutes).toBe(30);
    expect((await loadBookedTile(owner, studio, "everyone", NOW)).minutes).toBe(150);
    expect(db.range).toHaveBeenCalledWith(STUDIO, "2026-11-18T05:00:00.000Z", "2026-11-26T05:00:00.000Z");
  });
});
