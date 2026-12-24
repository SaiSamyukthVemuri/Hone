// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AVA, BEN, SERVICES, source, STUDIO, TEAM } from "./fixture";

const S = vi.hoisted(() => ({ role: "owner", who: "", source: null as unknown, own: null as unknown, asked: [] as unknown[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); }, notFound: () => { throw new Error("not-found"); }, useRouter: () => ({ push() {}, refresh() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { id: S.who, role: S.role, display_name: "Ava Test" }, studio: { id: STUDIO, name: "Sample Studio", timezone: "America/Toronto" } }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { enabled: true, tracks_from: "2026-01-01", period_kind: "month", period_anchor: "2024-01-01", practitioner_access: false, revision: 3 }, error: null }) }) }) }) }) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: async (name: string, a: { p_studio_id: string; p_practitioner_id: string }) => { S.asked.push([name, a.p_studio_id, a.p_practitioner_id]); return { data: S.own, error: null }; } }) }));
vi.mock("@/lib/commissions/server", async () => {
  const { openBook } = await import("@/lib/commissions/book");
  return {
    commissionAccess: async () => ({ available: true, enabled: true, ownEarnings: true }), loadSource: async () => S.source, loadBook: async () => (S.source ? { source: S.source, book: openBook(S.source as never) } : null),
    loadTeam: async () => TEAM, loadServices: async () => SERVICES, loadClientNames: async () => new Map([["client-v2", "Sample Client"], ["client-v4", "Other Client"]]),
  };
});
const page = async (path: string, props: object = {}) => {
  const mod = await import(/* @vite-ignore */ path);
  const doc = new DOMParser().parseFromString(renderToStaticMarkup(await mod.default(props)), "text/html");
  return Object.assign(doc, { text: (doc.body.textContent ?? "").replace(/\s+/g, " ") });
};
const B = "@/app/(app)/financials/commissions";
const q = (x: Record<string, string> = {}) => ({ searchParams: Promise.resolve(x) });

beforeEach(() => { S.role = "owner"; S.who = AVA; S.source = source(); S.own = null; S.asked = []; });

describe("Business > Commissions", () => {
  it("shows the totals, each practitioner, each service and what needs an answer", async () => {
    const p = await page(`${B}/page`, q());
    expect(p.text).toContain("Commission$250.00");
    expect(p.text).toContain("1 visit needs an answer from you.");
    const rows = [...p.querySelectorAll('[data-testid="commissions-cad"] table')][0].querySelectorAll("tbody tr");
    expect([...rows].map((r) => [...r.children].map((c) => c.textContent))).toEqual([["Ava Test", "$400.00", "$0.00", "$210.00", "$0.00", "$250.00"], ["Ben Test", "$100.00", "$0.00", "$40.00", "$0.00", "$40.00"]]);
    expect(p.text).toContain("Ava Test, April 2026");
  });
  it("keeps the chosen filters in every link and the download", async () => {
    const p = await page(`${B}/page`, q({ range: "last-month", who: AVA }));
    expect(p.text).toContain("April 2026");
    expect(p.querySelector('a[href*="export.csv"]')?.getAttribute("href")).toBe(`/financials/commissions/export.csv?range=last-month&who=${AVA}&page_studio=${STUDIO}`);
    expect((p.querySelector('select[name="who"] option[selected]') as HTMLOptionElement).value).toBe(AVA);
  });
  it("shows each calculation, the next statement and the client only to the owner", async () => {
    const p = await page(`${B}/[who]/page`, { params: Promise.resolve({ who: AVA }), ...q() });
    expect(p.text).toContain("Paid: $200.00Counts toward commission: $200.00Rate: 40%Commission: $80.00");
    expect(p.text).toContain("Shared pool: 40%");
    expect(p.text).toContain("Sample Client");
    expect(p.querySelector('[data-testid="next-statement-cad"]')?.textContent).toContain("To pay$210.00");
    expect(p.text).toContain("Undo adjustment");
    await expect(page(`${B}/[who]/page`, { params: Promise.resolve({ who: "someone" }), ...q() })).rejects.toThrow("not-found");
  });
  it("lists visits to answer with what the records already say", async () => {
    const p = await page(`${B}/review/page`, q());
    expect(p.text).toContain("May 4, 2026, Other Client, Electrolysis 60");
    expect(p.text).toContain("No chart says who did the treatment.");
    expect(p.text).toContain("Suggested: Ava Test");
  });
  it("a statement has the lines, the total and no client, and can be marked as paid", async () => {
    const p = await page(`${B}/statements/[id]/page`, { params: Promise.resolve({ id: source().statements[0].id }) });
    expect(p.querySelector('[data-testid="statement-total"]')?.textContent).toBe("$40.00");
    expect(p.text).toContain("Mark $40.00 as paid");
    expect(p.querySelector('[data-testid="statement-sheet"]')?.outerHTML).not.toMatch(/Client|client-/);
    await expect(page(`${B}/statements/[id]/page`, { params: Promise.resolve({ id: "x" }) })).rejects.toThrow("not-found");
  });
  it("refuses a practitioner on every page, before anything is read", async () => {
    S.role = "practitioner";
    for (const [path, props] of [[`${B}/page`, q()], [`${B}/[who]/page`, { params: Promise.resolve({ who: AVA }), ...q() }], [`${B}/review/page`, q()], [`${B}/statements/[id]/page`, { params: Promise.resolve({ id: "x" }) }]] as const) {
      const p = await page(path, props);
      expect([path, p.text]).toEqual([path, "Only the studio owner can see commissions."]);
    }
    for (const path of ["@/app/(app)/settings/team/commissions/page", "@/app/(app)/settings/team/commissions/[who]/page"]) expect((await page(path, { params: Promise.resolve({ who: AVA }) })).text).toContain("Only the studio owner can manage commissions.");
  });
  it("sends the owner to settings while it is switched off", async () => {
    S.source = null;
    await expect(page(`${B}/page`, q())).rejects.toThrow("redirect:/settings/team/commissions");
    expect((await page("@/app/(app)/settings/team/commissions/page")).text).toContain("Turn on commissions");
  });
});

describe("Settings > Commissions", () => {
  it("shows today's rate for each person", async () => {
    const p = await page("@/app/(app)/settings/team/commissions/page");
    expect(p.querySelector('[data-testid="commission-rates"]')?.textContent).toBe("Everyone without their own rateNot set. People without their own rate earn nothing until you add one.Set rateAva Test40%Change rateBen Test37%Change rate");
  });
  it("edits a rate from the day after the last statement, with its history", async () => {
    const p = await page("@/app/(app)/settings/team/commissions/[who]/page", { params: Promise.resolve({ who: AVA }) });
    expect(p.text).toContain("The earliest day is May 1, 2026");
    expect(p.querySelector('[data-testid="agreement-preview"]')?.textContent).toBe("40%$60.00");
    expect(p.querySelector('[data-testid="agreement-history"]')?.textContent).toContain("Version 1");
  });
});

describe("a practitioner's own earnings", () => {
  it("shows their amounts and nothing that gives away a colleague's: no pool, no payment on a shared visit, no client, no other name", async () => {
    S.role = "practitioner";
    S.own = source();
    const p = await page("@/app/(app)/earnings/page", q());
    expect(S.asked).toEqual([["commission_own_source", STUDIO, AVA]]);
    expect(p.text).toContain("Commission$210.00");
    expect(p.text).toContain("Shared visit, your 60 min");
    expect(p.documentElement.outerHTML).not.toMatch(/\$300|\$400|pool|37%|Ben|client-|Sample Client/i);
    expect(p.documentElement.outerHTML).not.toContain(BEN);
  });
  it("opens only their own statement", async () => {
    S.role = "practitioner";
    S.own = source();
    const id = source().statements[0].id;
    expect((await page("@/app/(app)/earnings/statements/[id]/page", { params: Promise.resolve({ id }) })).text).toContain("$40.00");
    S.who = BEN;
    S.own = source();
    await expect(page("@/app/(app)/earnings/statements/[id]/page", { params: Promise.resolve({ id }) })).rejects.toThrow("not-found");
  });
  it("says so when the owner hasn't opened it", async () => {
    S.role = "practitioner";
    expect((await page("@/app/(app)/earnings/page", q())).text).toContain("Earnings aren't shared with you");
  });
});
