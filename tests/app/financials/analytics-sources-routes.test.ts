import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { buildOverview } from "@/lib/business-analytics/overview-model";
import { resolvePeriod } from "@/lib/business-analytics/period";
// HON-222: the Sources page and its CSV. Synthetic values only.
const state = vi.hoisted(() => ({
  role: "owner",
  loads: [] as Array<{ raw: unknown; opts: unknown; studio: unknown }>,
  result: null as unknown,
  throwOnWho: null as unknown,
  jurisdiction: 0,
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { role: state.role }, studio: { id: "studio-1", timezone: "America/Toronto" } }),
  getCurrentPractitionerWithStudio: async () => {
    if (state.throwOnWho) throw state.throwOnWho;
    return { practitioner: { role: state.role }, studio: { id: "studio-1", timezone: "America/Toronto" } };
  },
}));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async () => {
    state.jurisdiction++;
    return { ok: true, jurisdiction: { currency: "cad" } };
  },
}));
vi.mock("@/lib/business-analytics/server/overview-read", () => ({
  loadOverview: async (_p: unknown, studio: unknown, _c: unknown, raw: unknown, opts: unknown) => {
    state.loads.push({ raw, opts, studio });
    return state.result;
  },
}));
const period = (() => {
  const r = resolvePeriod({ kind: "custom", today: "2026-11-30", from: "2026-11-01", to: "2026-11-30" });
  if (!r.ok) throw new Error(r.error);
  return r.period;
})();
const appts = [{ id: "a1", clientId: "client-a1", startsAt: "2026-11-05T15:00:00Z", status: "completed", practitionerId: "pr-1", serviceId: null, durationMinutes: 60 }];
const okRead = () => ({
  access: "granted",
  ok: true,
  notices: [],
  practitionerOptions: [{ id: "pr-1", label: "Ada Example" }],
  params: { periodKind: "custom", from: "2026-11-01", to: "2026-11-30", compare: "preceding", practitioner: { kind: "one", practitionerId: "pr-1" }, series: "money" },
  view: buildOverview({
    timezone: "America/Toronto", currency: "cad", nowIso: "2026-11-30T20:00:00Z", period, filter: { kind: "one", practitionerId: "pr-1" },
    current: { ok: true, value: { appointments: appts, money: { ok: true, value: { cardRows: [], settlementRows: [{ appointmentId: "a1", method: "paid_cash", amountCents: 5000, currency: "cad", quotedAmountCents: 5000 }], legacyFeeRows: [] } } } },
    comparison: { ok: false, reason: "read_failed" },
    history: { ok: true, value: { appointments: [] } },
    followThrough: { ok: true, value: { past: [], future: [] } },
    practitioners: [{ id: "pr-1", displayName: "Ada Example", active: true }],
    classesRead: ["recorded_at_visit"],
    names: { ok: false },
    sources: { ok: true, value: new Map([["a1", "instagram"]]) },
  }),
});
beforeEach(() => Object.assign(state, { role: "owner", loads: [], result: okRead(), throwOnWho: null, jurisdiction: 0 }));
const ID = "11111111-2222-4333-8444-555555555555";
const get = async (qs = `?practitioner=${ID}&period=custom&from=2026-11-01&to=2026-11-30`) => {
  const { GET } = await import("@/app/(app)/financials/analytics/sources/export.csv/route");
  return GET(new NextRequest(`http://localhost/financials/analytics/sources/export.csv${qs}`));
};
describe("HON-222: the Sources CSV route", () => {
  it("a non-owner is refused with 403 and nothing is read, not even the currency", async () => {
    for (const role of ["practitioner", "assistant", "admin", "", "OWNER"]) {
      Object.assign(state, { role, loads: [], jurisdiction: 0 });
      expect((await get()).status, role).toBe(403);
      expect(state.loads, role).toEqual([]);
      expect(state.jurisdiction, role).toBe(0);
    }
  });
  it("asks the loader for the signed-in studio, in strict mode, with sources and without names", async () => {
    await get();
    expect(state.loads[0].opts).toEqual({ strict: true, names: false, sources: true });
    expect(state.loads[0].studio).toEqual({ id: "studio-1", timezone: "America/Toronto" });
  });
  it("is the table as a file: counts and totals only, named for the period, never cached", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="analytics-sources-2026-11-01-to-2026-11-30.csv"');
    expect(res.headers.get("Cache-Control")).toBe("no-store, private");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const body = await res.text();
    expect(body).toContain("Instagram,1,1,50.00,CAD");
    expect(body).toContain("Total,1,1,50.00,CAD");
    const everything = `${body}\n${[...res.headers.entries()].join("\n")}`;
    for (const secret of [ID, "pr-1", "client-a1", "Ada"]) expect(everything, secret).not.toContain(secret);
  });
  it("refusals are 403 or 409, a bad value is 400, and any other failure is 503", async () => {
    const { IdentityRefusalError } = await import("@/lib/supabase/identity-refusal");
    state.throwOnWho = new (IdentityRefusalError as unknown as new (m: string) => Error)("refused");
    expect((await get()).status).toBe(403);
    state.throwOnWho = { digest: "NEXT_REDIRECT;replace;/login;307;" };
    expect((await get()).status).toBe(403);
    state.throwOnWho = new Error("database down");
    expect((await get()).status).toBe(503);
    expect(state.loads).toEqual([]);
    state.throwOnWho = null;
    state.result = { access: "refused" };
    expect((await get()).status).toBe(403);
    state.result = { access: "granted", ok: false, reason: "bad_request", notices: [] };
    expect((await get()).status).toBe(400);
    for (const reason of ["read_failed", "too_many_appointments", "period_invalid"]) {
      state.result = { access: "granted", ok: false, reason, notices: [] };
      expect((await get()).status, reason).toBe(503);
    }
  });
});
describe("HON-222: the Sources page", () => {
  const page = async (qs: Record<string, string | string[]> = {}) => {
    const mod = await import("@/app/(app)/financials/analytics/sources/page");
    return mod.default({ searchParams: Promise.resolve(qs) });
  };
  it("a non-owner sees the owner-only sentence and nothing is read", async () => {
    for (const role of ["practitioner", "assistant", ""]) {
      Object.assign(state, { role, loads: [], jurisdiction: 0 });
      expect(JSON.stringify(await page()), role).toContain("owner");
      expect(state.loads, role).toEqual([]);
      expect(state.jurisdiction, role).toBe(0);
    }
  });
  it("an owner sees the table under the Sources tab, with every source, Not recorded and a total", async () => {
    const html = renderToStaticMarkup((await page()) as never);
    expect(state.loads[0].opts).toEqual({ strict: false, names: false, sources: true });
    expect(html).toMatch(/<span aria-current="page"[^>]*>Sources<\/span>/);
    expect(html).toContain("Bookings by source");
    for (const label of ["Google", "Instagram", "Friend or referral", "Existing client", "Studio website", "Other", "Prefer not to say", "Not recorded", "Total"]) expect(html, label).toContain(`>${label}</th>`);
    expect(html).toMatch(/data-source="instagram"[\s\S]*?>1<\/td>[\s\S]*?>1<\/td>[\s\S]*?>\$50\.00<\/td>/);
    expect(html).toContain('href="/financials/analytics/sources/export.csv?');
    expect(html).not.toContain("client-a1");
  });
  it("a failed read shows the honest sentence, not a partial table", async () => {
    state.result = { access: "granted", ok: false, reason: "read_failed", notices: [] };
    const html = renderToStaticMarkup((await page()) as never);
    expect(html).toContain("could not be read");
    expect(html).not.toContain("<table");
  });
});
