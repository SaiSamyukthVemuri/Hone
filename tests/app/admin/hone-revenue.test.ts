// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

type Result = { data: unknown[] | null; error: { code?: string; message: string } | null };
const DB = vi.hoisted(() => ({ order: [] as string[], tables: {} as Record<string, unknown>, filters: [] as string[], refuse: false }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: async () => { DB.order.push("admin"); if (DB.refuse) throw new Error("NEXT_NOT_FOUND"); } }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      DB.order.push(table);
      const result = DB.tables[table] as Result;
      const q = { select: () => q, order: () => q, eq: (c: string, v: unknown) => { DB.filters.push(`${table}.${c}=${v}`); return q; }, not: (c: string) => { DB.filters.push(`${table}.${c} set`); return q; },
        range: async (from: number, to: number): Promise<Result> => ({ data: result.data?.slice(from, to + 1) ?? null, error: result.error }) };
      return q;
    },
  }),
}));
const { default: RevenuePage } = await import("@/app/admin/revenue/page");
const { sumHoneFees } = await import("@/lib/admin/hone-revenue");

const fee = (id: string, over: Record<string, unknown> = {}) => ({ id, studio_id: "s-ca", currency: "cad", created_at: "2026-11-10T15:00:00Z", platform_fee_cents: 50, platform_fee_refunded_cents: 0, platform_fee_checked_at: "2026-11-11T00:00:00Z", ...over });
const ok = (data: unknown[]): Result => ({ data, error: null });
beforeEach(() => {
  DB.order = []; DB.filters = []; DB.refuse = false;
  DB.tables = {
    payment_charge_attempts: ok([fee("1", { platform_fee_cents: 5_000, platform_fee_refunded_cents: 1_250 }), fee("2", { created_at: "2026-12-01T00:00:00Z" }), fee("3", { studio_id: "s-us", currency: "usd", platform_fee_cents: 75 })]),
    studios: ok([{ id: "s-ca", name: "Maple Studio" }, { id: "s-us", name: "Oak Studio" }]),
    studio_platform_fee_exemptions: ok([]),
    studio_payment_jurisdictions: ok([{ studio_id: "s-ca", payment_country: "CA" }, { studio_id: "s-us", payment_country: "US" }]),
  };
});
async function render(): Promise<Document> {
  return new DOMParser().parseFromString(renderToStaticMarkup(await RevenuePage()), "text/html");
}
const table = (doc: Document, label: string) => [...doc.querySelectorAll(`table[aria-label="${label}"] tbody tr`)].map((tr) => [...tr.children].map((c) => c.textContent));

describe("Hone's own revenue in Admin", () => {
  it("adds up what Hone took and returned, never two currencies together", () => {
    const rows = [
      { studioId: "a", currency: "CAD", month: "2026-11", feeCents: 5_000, returnedCents: 1_250 },
      { studioId: "a", currency: "CAD", month: "2026-12", feeCents: 50, returnedCents: 0 },
      { studioId: "b", currency: "USD", month: "2026-11", feeCents: 75, returnedCents: 0 },
      { studioId: "b", currency: "USD", month: "2026-11", feeCents: 25, returnedCents: null },
    ];
    expect(sumHoneFees(rows, (r) => r.currency)).toEqual([
      { key: "CAD", currency: "CAD", payments: 2, unknownPayments: 0, grossCents: 5_050, returnedCents: 1_250, netCents: 3_800 },
      { key: "USD", currency: "USD", payments: 2, unknownPayments: 1, grossCents: 100, returnedCents: 0, netCents: 75 },
    ]);
  });

  it("shows gross, returned and net by currency, studio with country, and month", async () => {
    const doc = await render();
    expect(table(doc, "Hone transaction fee by currency")).toEqual([["CAD", "2", "50.50", "12.50", "38.00"], ["USD", "1", "0.75", "0.00", "0.75"]]);
    expect(table(doc, "Hone transaction fee by studio")).toEqual([["Maple Studio", "Canada", "CAD", "2", "50.50", "12.50", "38.00"], ["Oak Studio", "United States", "USD", "1", "0.75", "0.00", "0.75"]]);
    expect(table(doc, "Hone transaction fee by month")).toEqual([["2026-12", "CAD", "1", "0.50", "0.00", "0.50"], ["2026-11", "CAD", "1", "50.00", "12.50", "37.50"], ["2026-11", "USD", "1", "0.75", "0.00", "0.75"]]);
  });

  it.each([null, 20])("never shows an unknown return as zero or as the old figure (recorded before: %s)", async (before) => {
    DB.tables.payment_charge_attempts = ok([fee("1"), fee("2", { platform_fee_refunded_cents: before, platform_fee_checked_at: null }), fee("3", { studio_id: "s-us", currency: "usd" })]);
    const doc = await render();
    expect(table(doc, "Hone transaction fee by currency")).toEqual([["CAD", "2", "1.00", "Not known for 1 payment", "Not known for 1 payment"], ["USD", "1", "0.50", "0.00", "0.50"]]);
    expect(table(doc, "Hone transaction fee by month")[0]).toEqual(["2026-11", "CAD", "2", "1.00", "Not known for 1 payment", "Not known for 1 payment"]);
  });

  it("checks the operator before any read, and reads only live, finished payments that carry a fee", async () => {
    await render();
    expect(DB.order[0]).toBe("admin");
    expect(DB.filters).toEqual(["payment_charge_attempts.stripe_livemode=true", "payment_charge_attempts.status=succeeded", "payment_charge_attempts.platform_fee_cents set"]);
    DB.order = []; DB.refuse = true;
    await expect(RevenuePage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(DB.order).toEqual(["admin"]);
  });

  it("never names treatment money, and says where subscription money is", async () => {
    const text = (await render()).body.textContent!;
    expect(text).toContain("What clients pay studios is not Hone's revenue and is not shown here.");
    expect(text).toContain("What studios pay for their plan is on Subscriptions.");
  });

  it("lists who is exempt from the fee by the newest record of each studio, and never reads a failure as nobody", async () => {
    const entry = (id: string, studio_id: string, exempt: boolean, reason: string) => ({ id, studio_id, exempt, reason, actor: "operator@example.test", recorded_at: "2026-12-01T12:00:00Z", studios: { name: { a: "Maple Studio", b: "Oak Studio" }[studio_id] } });
    const part = async () => (await render()).querySelector('section[aria-label="Exempt from the fee"]');
    DB.tables.studio_platform_fee_exemptions = ok([entry("1", "a", true, "first"), entry("2", "b", true, "agreement 7"), entry("3", "a", false, "ended")]);
    const rows = [...(await part())!.querySelectorAll("li")];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("Oak Studio");
    expect(rows[0]!.textContent).toContain("agreement 7");
    expect(rows[0]!.querySelector("a")!.getAttribute("href")).toBe("/admin/studios/b");
    DB.tables.studio_platform_fee_exemptions = ok([]);
    expect((await part())!.textContent).toContain("No studio is exempt.");
    DB.tables.studio_platform_fee_exemptions = { data: null, error: { code: "57014", message: "timeout" } };
    expect((await part())!.textContent).toContain("couldn't be read");
    DB.tables.studio_platform_fee_exemptions = { data: null, error: { code: "42P01", message: "no table" } };
    expect(await part()).toBeNull();
  });

  it("says not available before the fee columns exist, an error when a read fails, and nothing taken when empty", async () => {
    DB.tables.payment_charge_attempts = { data: null, error: { code: "42703", message: "column does not exist" } };
    expect((await render()).body.textContent).toContain("Not available yet (migration pending).");
    DB.tables.payment_charge_attempts = { data: null, error: { code: "57014", message: "timeout" } };
    const failed = await render();
    expect(failed.querySelector('[role="alert"]')?.textContent).toContain("couldn't be read");
    expect(failed.querySelector("table")).toBeNull();
    DB.tables.payment_charge_attempts = ok([]);
    expect((await render()).body.textContent).toContain("No Hone transaction fee has been taken yet.");
  });
});
