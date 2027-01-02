import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "owner" as string,
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  data: [{ out_result: "initialized", out_payment_country: "CA", out_payment_currency: "cad" }] as unknown,
  rpcError: null as unknown,
  throwRpc: false,
  alertOk: true,
  alerts: [] as Array<Record<string, unknown>>,
}));
const revalidate = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p1", role: h.role }, studio: { id: "s1" } }),
}));
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlertDurably: async (input: Record<string, unknown>) => {
    h.alerts.push(input);
    return h.alertOk;
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (h.throwRpc) throw new Error("network");
      h.calls.push({ fn, args });
      return { data: h.data, error: h.rpcError };
    },
  }),
}));

const { saveStudioCountryAction } = await import("@/app/(app)/settings/payments/country-actions");
const { COUNTRY_REFUSALS, SAVE_FAILED } = await import("@/lib/billing/studio-country");

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}
const result = (r: string) => [{ out_result: r, out_payment_country: null, out_payment_currency: null }];

beforeEach(() => {
  h.role = "owner";
  h.calls = [];
  h.data = result("initialized");
  h.rpcError = null;
  h.throwRpc = false;
  h.alertOk = true;
  h.alerts = [];
  revalidate.mockClear();
});

describe("saveStudioCountryAction", () => {
  it("refuses anyone but the owner before calling the database", async () => {
    for (const role of ["practitioner", "receptionist", "admin"]) {
      h.role = role;
      expect(await saveStudioCountryAction(form({ country: "CA", expected_country: "" }))).toEqual({
        ok: false,
        error: "Only the studio owner can set the country and currency.",
      });
    }
    expect(h.calls).toEqual([]);
  });

  it("refuses a country it does not offer, or a malformed expected country, before calling the database", async () => {
    const cases: Array<Record<string, string>> = [
      { country: "GB", expected_country: "" },
      { country: "", expected_country: "" },
      { country: "US", expected_country: "XX" },
      { country: "US" },
    ];
    for (const fields of cases) {
      const r = await saveStudioCountryAction(form(fields));
      expect(r).toEqual({ ok: false, error: "Choose Canada or the United States." });
    }
    expect(h.calls).toEqual([]);
  });

  it("saves the studio from the session, with the country the page showed and the price confirmation", async () => {
    const r = await saveStudioCountryAction(form({ country: "US", expected_country: "", prices_confirmed: "on", studio_id: "other" }));
    expect(r).toEqual({ ok: true, saved: { country: "US", currency: "usd" } });
    expect(h.calls).toEqual([{
      fn: "set_studio_payment_country_as_owner",
      args: { p_studio_id: "s1", p_expected_country: null, p_payment_country: "US", p_prices_confirmed: true },
    }]);
    expect(revalidate.mock.calls.map((c) => c[0])).toEqual([
      "/settings/payments/country", "/settings/payments/taxes", "/settings/payments/setup", "/settings/payments/fees",
    ]);
    expect(h.alerts).toEqual([]);
  });

  it("passes a change as a compare-and-set on the saved country, without confirmation unless ticked", async () => {
    h.data = result("changed");
    expect(await saveStudioCountryAction(form({ country: "CA", expected_country: "US" }))).toEqual({ ok: true, saved: { country: "CA", currency: "cad" } });
    expect(h.calls[0]!.args).toMatchObject({ p_expected_country: "US", p_payment_country: "CA", p_prices_confirmed: false });
    h.data = result("unchanged");
    expect((await saveStudioCountryAction(form({ country: "CA", expected_country: "CA" }))).ok).toBe(true);
  });

  it.each([
    ["stale", false, undefined],
    ["not_owner", false, undefined],
    ["invalid_input", false, undefined],
    ["prices_unconfirmed", false, undefined],
    ["refused_tax_collection_on", false, "taxes"],
    ["refused_account_unobserved", false, "payment_setup"],
    ["refused_payment_account", true, undefined],
    ["refused_payment_history", true, undefined],
    ["refused_books_history", true, undefined],
    ["refused_platform_fee_on", true, undefined],
    ["refused_plan_checkout_open", false, undefined],
    ["refused_currency_history", true, undefined],
    ["refused_account_mismatch", true, undefined],
    ["refused_needs_review", true, undefined],
  ] as const)("%s: tells the owner what happened, flags support only for a conflict", async (outcome, support, fix) => {
    h.data = result(outcome);
    const r = await saveStudioCountryAction(form({ country: "CA", expected_country: "" }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toBe(COUNTRY_REFUSALS[outcome].message("CA"));
    if (support) expect(r.error).toMatch(/[Ee]mail hello@hone\.care\.$/);
    expect(r.fix).toBe(fix);
    expect(revalidate).not.toHaveBeenCalled();
    if (support) {
      expect(h.alerts).toEqual([{
        severity: "warning",
        event: "studio_country_needs_support",
        message: "An owner's country and currency choice was refused and needs Hone support.",
        studioId: "s1",
        route: "/settings/payments/country",
        safeDetails: { result: outcome, chosen_country: "CA" },
      }]);
    } else {
      expect(h.alerts).toEqual([]);
    }
  });

  it("gives the owner the same next step when the flag could not be recorded", async () => {
    h.data = result("refused_currency_history");
    h.alertOk = false;
    const r = await saveStudioCountryAction(form({ country: "US", expected_country: "" }));
    expect(r).toEqual({ ok: false, error: COUNTRY_REFUSALS.refused_currency_history.message("US") });
  });

  it("fails closed with a retry message on a database error, an unknown result or a lost call", async () => {
    h.rpcError = { code: "42883" };
    expect(await saveStudioCountryAction(form({ country: "CA", expected_country: "" }))).toEqual({ ok: false, error: SAVE_FAILED });
    h.rpcError = null;
    h.data = result("refused_priced_configuration");
    expect(await saveStudioCountryAction(form({ country: "CA", expected_country: "" }))).toEqual({ ok: false, error: SAVE_FAILED });
    h.data = null;
    expect(await saveStudioCountryAction(form({ country: "CA", expected_country: "" }))).toEqual({ ok: false, error: SAVE_FAILED });
    h.throwRpc = true;
    expect(await saveStudioCountryAction(form({ country: "CA", expected_country: "" }))).toEqual({ ok: false, error: SAVE_FAILED });
    expect(revalidate).not.toHaveBeenCalled();
    expect(h.alerts).toEqual([]);
  });
});
