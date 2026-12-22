import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ who: { practitioner: { id: "p1", role: "owner" }, studio: { id: "s1", name: "Synthetic", timezone: "America/Toronto" } }, book: vi.fn(), owed: vi.fn(), jurisdiction: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => h.who }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: h.jurisdiction }));
vi.mock("@/lib/practice-finance/service-book-read", () => ({ loadServiceBook: h.book }));
vi.mock("@/lib/practice-finance/outstanding-read", () => ({ loadOutstanding: h.owed }));

import { readOutstandingAction, readServiceBookAction } from "@/app/(app)/financials/books/overview-actions";

beforeEach(() => {
  h.who = { practitioner: { id: "p1", role: "owner" }, studio: { id: "s1", name: "Synthetic", timezone: "America/Toronto" } };
  h.book.mockReset().mockResolvedValue({ ok: false, reason: "read_failed" });
  h.owed.mockReset().mockResolvedValue({ status: "off" });
  h.jurisdiction.mockReset().mockResolvedValue({ ok: true, jurisdiction: { country: "CA", currency: "cad" } });
});

describe("Books Overview reads from the browser", () => {
  it("reads the signed-in owner's own studio, for the dates asked for", async () => {
    await readServiceBookAction("s1", "2026-11-01", "2026-11-30");
    expect(h.book).toHaveBeenCalledWith(h.who, "cad", { start: "2026-11-01", end: "2026-11-30" });
    await readOutstandingAction("s1");
    expect(h.owed).toHaveBeenCalledWith(h.who, "cad");
  });

  it("refuses anyone but the owner, and a page left open on another studio, before any read", async () => {
    h.who = { ...h.who, practitioner: { id: "p2", role: "practitioner" } };
    expect(await readServiceBookAction("s1", "2026-11-01", "2026-11-30")).toEqual({ ok: false, reason: "refused" });
    expect(await readOutstandingAction("s1")).toEqual({ status: "failed" });
    h.who = { ...h.who, practitioner: { id: "p1", role: "owner" } };
    expect(await readServiceBookAction("s2", "2026-11-01", "2026-11-30")).toEqual({ ok: false, reason: "refused" });
    expect(await readOutstandingAction("s2")).toEqual({ status: "failed" });
    expect([h.jurisdiction, h.book, h.owed].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it.each([["2026-11-31", "2026-12-01"], ["2026-11-30", "2026-11-01"], ["2026-11-01T00:00", "2026-11-30"], [null, "2026-11-30"], [["2026-11-01"], "2026-11-30"]])("refuses dates that are not a range: %s to %s", async (start, end) => {
    expect(await readServiceBookAction("s1", start as string, end as string)).toEqual({ ok: false, reason: "read_failed" });
    expect(h.book).not.toHaveBeenCalled();
  });

  it("a year is allowed, and a longer range is called too long, not too many visits", async () => {
    await readServiceBookAction("s1", "2026-01-01", "2026-12-31");
    expect(h.book).toHaveBeenCalledTimes(1);
    expect(await readServiceBookAction("s1", "2025-01-01", "2026-12-31")).toEqual({ ok: false, reason: "too_long" });
  });
});
