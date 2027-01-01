import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  COUNTRY_OPTIONS,
  COUNTRY_REFUSALS,
  OWNER_COUNTRY_RESULTS,
  countryBlock,
  countryNotSet,
  describeJurisdiction,
  jurisdictionFor,
  parseCountry,
  parseOwnerCountryResult,
  parseStudioCountryView,
} from "@/lib/billing/studio-country";

const migration = readFileSync("supabase/migrations/0746_owner_studio_country_currency.sql", "utf8");

describe("studio country and currency", () => {
  it("offers exactly Canada in CAD and the United States in USD, and the currency always follows the country", () => {
    expect(COUNTRY_OPTIONS.map((o) => [o.country, o.currency, o.label])).toEqual([
      ["CA", "cad", "Canada"],
      ["US", "usd", "United States"],
    ]);
    expect(jurisdictionFor("CA")).toEqual({ country: "CA", currency: "cad" });
    expect(jurisdictionFor("US")).toEqual({ country: "US", currency: "usd" });
    expect(describeJurisdiction(jurisdictionFor("US"))).toBe("United States · US dollars (USD)");
    for (const bad of ["", "ca", "GB", null, undefined, 1]) expect(parseCountry(bad)).toBeNull();
  });

  it("reads the display row and rejects anything it does not recognise", () => {
    expect(parseStudioCountryView({ payment_country: null, payment_currency: null, has_prices: false, change_blocked: null }))
      .toEqual({ saved: null, hasPrices: false, blocked: null });
    expect(parseStudioCountryView({ payment_country: "US", payment_currency: "usd", has_prices: true, change_blocked: "payment_history" }))
      .toEqual({ saved: { country: "US", currency: "usd" }, hasPrices: true, blocked: "payment_history" });
    expect(parseStudioCountryView({ payment_country: "US", payment_currency: "cad", has_prices: true, change_blocked: null })).toBeNull();
    expect(parseStudioCountryView({ payment_country: "CA", payment_currency: null, has_prices: true, change_blocked: null })).toBeNull();
    expect(parseStudioCountryView({ payment_country: null, payment_currency: null, has_prices: "yes", change_blocked: null })).toBeNull();
    expect(parseStudioCountryView({ payment_country: null, payment_currency: null, has_prices: false, change_blocked: "other" })).toBeNull();
    expect(parseStudioCountryView(null)).toBeNull();
    expect(parseStudioCountryView(undefined)).toBeNull();
  });

  it("knows every result the owner command can return, and nothing else", () => {
    const fromSql = new Set<string>();
    const body = migration.slice(migration.indexOf("create function public.set_studio_payment_country_as_owner("));
    for (const m of body.matchAll(/'([a-z_]+)'::text/g)) fromSql.add(m[1]!);
    for (const m of body.matchAll(/(?:then|else|when '[a-z_]+' then) '([a-z_]+)'/g)) fromSql.add(m[1]!);
    // Passed through from the from-history command by name; the currency case expression is not a result.
    fromSql.add("refused_currency_history");
    fromSql.add("refused_account_mismatch");
    fromSql.delete("cad");
    fromSql.delete("usd");
    expect([...fromSql].sort()).toEqual([...OWNER_COUNTRY_RESULTS].sort());
    for (const r of OWNER_COUNTRY_RESULTS) expect(parseOwnerCountryResult(r)).toBe(r);
    expect(parseOwnerCountryResult("refused_priced_configuration")).toBeNull();
    expect(parseOwnerCountryResult(undefined)).toBeNull();
  });

  it("flags for support exactly the conflicts and ambiguous evidence, and points the owner at a fix for the rest", () => {
    const support = Object.entries(COUNTRY_REFUSALS).filter(([, r]) => r.support).map(([k]) => k).sort();
    expect(support).toEqual([
      "refused_account_mismatch",
      "refused_books_history",
      "refused_currency_history",
      "refused_needs_review",
      "refused_payment_account",
      "refused_payment_history",
      "refused_platform_fee_on",
    ]);
    expect(COUNTRY_REFUSALS.refused_tax_collection_on.fix).toBe("taxes");
    expect(COUNTRY_REFUSALS.refused_account_unobserved.fix).toBe("payment_setup");
    expect(COUNTRY_REFUSALS.refused_currency_history.message("CA")).toContain("not in Canadian dollars, so your studio can't be set to Canada")
    expect(COUNTRY_REFUSALS.refused_currency_history.message("US")).toContain("not in US dollars, so your studio can't be set to the United States");
    expect(COUNTRY_REFUSALS.refused_account_mismatch.message("US")).toContain("not confirmed for the United States.");
    expect(COUNTRY_REFUSALS.refused_tax_collection_on.message("CA")).toContain("If you can't turn it off, email ");
  });

  it("the locked page and the refused save say the same thing, for every block the database can return", () => {
    const body = migration.slice(migration.indexOf("create function public.studio_payment_trace("), migration.indexOf("create function public.get_studio_payment_country_display("));
    const blocks = new Set([...body.matchAll(/(?:return|then|select) '([a-z_]+)'/g)].map((m) => m[1]!));
    expect([...blocks].sort()).toEqual(["books_history", "payment_account", "payment_history", "platform_fee_on", "tax_collection_on", "unlisted_money_table"]);
    for (const b of blocks) {
      const view = parseStudioCountryView({ payment_country: "CA", payment_currency: "cad", has_prices: false, change_blocked: b });
      const text = countryBlock(view!.blocked!).text;
      expect(Object.values(COUNTRY_REFUSALS).map((r) => r.message("CA"))).toContain(text);
    }
    expect(countryBlock("tax_collection_on").fix).toBe("taxes");
  });

  it("says the country is not set only when the read found none, never when it could not be read", () => {
    expect(countryNotSet({ ok: false, reason: "missing" })).toBe(true);
    expect(countryNotSet({ ok: false, reason: "read_failed" })).toBe(false);
    expect(countryNotSet({ ok: false, reason: "invalid" })).toBe(false);
    expect(countryNotSet({ ok: true, jurisdiction: { country: "CA", currency: "cad" } })).toBe(false);
    expect(countryNotSet(null)).toBe(false);
  });

  it("writes UI copy without em dashes, ids or internal result names", () => {
    const copy = [
      ...Object.values(COUNTRY_REFUSALS).map((r) => r.message("CA")),
    ];
    for (const text of copy) {
      expect(text).not.toMatch(/[—–]/);
      expect(text).not.toMatch(/_|refused|acct_/);
    }
  });
});
