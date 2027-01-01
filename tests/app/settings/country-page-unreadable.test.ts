import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ answer: { data: null, error: null } as { data: unknown; error: unknown }, throws: false }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async () => {
      if (h.throws) throw new Error("network");
      return h.answer;
    },
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { role: "owner" }, studio: { id: "studio" } }),
}));
vi.mock("@/app/(app)/settings/payments/country/CountryCurrencyForm", () => ({
  CountryCurrencyForm: ({ view }: { view: unknown }) => createElement("pre", null, JSON.stringify(view)),
}));

import CountryCurrencyPage from "@/app/(app)/settings/payments/country/page";

const page = async () => renderToStaticMarkup(await CountryCurrencyPage());

beforeEach(() => {
  h.answer = { data: null, error: null };
  h.throws = false;
});

describe("the country page when the country cannot be read", () => {
  it.each([
    ["a database error", { data: null, error: { code: "57014" } }, false],
    ["a lost connection", { data: null, error: null }, true],
    ["no row", { data: [], error: null }, false],
    ["a pair it does not know", { data: [{ payment_country: "CA", payment_currency: "usd", has_prices: false, change_blocked: null }], error: null }, false],
  ])("%s shows a load error, never the form for a studio with no country", async (_name, answer, throws) => {
    h.answer = answer;
    h.throws = throws;
    const html = await page();
    expect(html).toContain("Country and currency can&#x27;t be loaded right now.");
    expect(html).not.toContain("<pre>");
  });

  it("a studio with no country gets the form", async () => {
    h.answer = { data: [{ payment_country: null, payment_currency: null, has_prices: false, change_blocked: null }], error: null };
    expect(await page()).toContain("<pre>");
  });
});
