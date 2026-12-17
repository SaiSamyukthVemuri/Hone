import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaxSetupDraft } from "@/lib/billing/tax/setup-draft";

const h = vi.hoisted(() => ({
  role: "owner" as string,
  rollout: true,
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  results: {} as Record<string, unknown>,
  ids: [] as string[],
  settings: { data: [{ collection: "off", version: 2 }], error: null } as { data: unknown; error: unknown },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p1", role: h.role }, studio: { id: "s1", timezone: "America/Toronto" } }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: async () => ({ data: h.rollout, error: null }) }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const chain = { select: () => chain, eq: () => chain, order: () => chain, limit: async () => (table === "studio_tax_settings" ? h.settings : { data: null, error: "unexpected table" }) };
      return chain;
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      h.calls.push({ fn, args });
      if (fn === "create_studio_tax") return { data: [{ result: "created", studio_tax_id: h.ids.shift() }], error: null };
      return { data: h.results[fn] ?? [{ result: fn === "confirm_studio_tax_collection" ? "on" : "saved", version: 3 }], error: null };
    },
  }),
}));

const { enableTaxesFromSetupAction } = await import("@/app/(app)/settings/payments/tax-actions");

const DRAFT: TaxSetupDraft = {
  schema: 1,
  step: 3,
  rates: [
    { kind: "new", key: "r1", label: "HST", ratePercent: "13", effectiveFrom: "2027-01-01" },
    { kind: "existing", id: "t-old", label: "GST", rateMilliPct: 5000, effectiveFrom: "2026-01-01" },
  ],
  registration: "123456789RT0001",
  ratesConfirmed: true,
  assignments: { "svc-1": "r1", "svc-2": "exempt", "svc-3": "t-old" },
};
const submit = (over: Partial<{ draft: unknown; version: number; responsibility: boolean }> = {}) =>
  enableTaxesFromSetupAction({ draft: DRAFT, version: 2, responsibility: true, ...over });

beforeEach(() => {
  h.role = "owner";
  h.rollout = true;
  h.calls = [];
  h.results = {};
  h.ids = ["t-new-1", "t-new-2"];
  h.settings = { data: [{ collection: "off", version: 2 }], error: null };
});

describe("enableTaxesFromSetupAction", () => {
  it("creates the new rates, then sets each service, then turns collection on, in one confirmation", async () => {
    expect(await submit()).toEqual({ ok: true });
    expect(h.calls.map((c) => c.fn)).toEqual([
      "create_studio_tax",
      "set_studio_tax_service_choice",
      "set_studio_tax_service_choice",
      "set_studio_tax_service_choice",
      "confirm_studio_tax_collection",
    ]);
    expect(h.calls[0].args).toEqual({ p_studio_id: "s1", p_label: "HST", p_rate_milli_pct: 13_000, p_effective_from: "2027-01-01", p_rate_confirmed: true });
    expect(h.calls.slice(1, 4).map((c) => c.args)).toEqual([
      { p_studio_id: "s1", p_service_id: "svc-1", p_choice: "named_tax", p_studio_tax_id: "t-new-1", p_pricing_mode: "exclusive" },
      { p_studio_id: "s1", p_service_id: "svc-2", p_choice: "exempt", p_studio_tax_id: null, p_pricing_mode: null },
      { p_studio_id: "s1", p_service_id: "svc-3", p_choice: "named_tax", p_studio_tax_id: "t-old", p_pricing_mode: "exclusive" },
    ]);
    expect(h.calls[4].args).toEqual({ p_studio_id: "s1", p_expected_version: 2, p_registration_number: "123456789RT0001", p_accept_responsibility: true });
  });

  it("writes nothing when another tab already turned collection on, so a stale confirmation cannot change live service taxes", async () => {
    h.settings = { data: [{ collection: "on", version: 3 }], error: null };
    expect(await submit()).toMatchObject({ ok: false, error: "Tax settings have changed. Refresh and review them before continuing." });
    h.settings = { data: [{ collection: "on", version: 2 }], error: null };
    expect(await submit()).toMatchObject({ ok: false, error: "Tax settings have changed. Refresh and review them before continuing." });
    expect(h.calls).toEqual([]);
  });

  it("writes nothing when the settings version moved since the page loaded, or cannot be read", async () => {
    h.settings = { data: [{ collection: "off", version: 3 }], error: null };
    expect(await submit()).toMatchObject({ ok: false, error: "Tax settings have changed. Refresh and review them before continuing." });
    h.settings = { data: null, error: { code: "57014" } };
    expect(await submit()).toMatchObject({ ok: false });
    h.settings = { data: [], error: null };
    expect(await submit({ version: 0 })).toEqual({ ok: true });
    expect(h.calls.map((c) => c.fn).at(-1)).toBe("confirm_studio_tax_collection");
  });

  it("writes nothing without the responsibility acknowledgement or the rate confirmation", async () => {
    expect(await submit({ responsibility: false })).toMatchObject({ ok: false, error: "Confirm your tax responsibilities to continue." });
    expect(await submit({ draft: { ...DRAFT, ratesConfirmed: false } })).toMatchObject({ ok: false, error: "Confirm that the rates are correct before you continue." });
    expect(h.calls).toEqual([]);
  });

  it("writes nothing for a malformed draft, a bad rate, or a service pointed at an unknown rate", async () => {
    expect(await submit({ draft: { nope: true } })).toMatchObject({ ok: false });
    expect(await submit({ draft: { ...DRAFT, rates: [{ ...DRAFT.rates[0], ratePercent: "45" }, DRAFT.rates[1]] } })).toMatchObject({ ok: false });
    expect(await submit({ draft: { ...DRAFT, assignments: { "svc-1": "r9" } } })).toMatchObject({ ok: false });
    expect(h.calls).toEqual([]);
  });

  it("refuses a non-owner and a studio outside the rollout before any write", async () => {
    h.role = "practitioner";
    expect(await submit()).toMatchObject({ ok: false, error: "Only the studio owner can change taxes." });
    h.role = "owner";
    h.rollout = false;
    expect(await submit()).toMatchObject({ ok: false, error: "Taxes are not available for this studio yet." });
    expect(h.calls).toEqual([]);
  });

  it("reports the rates it created when the final confirmation is refused, so a retry reuses them", async () => {
    h.results.confirm_studio_tax_collection = [{ result: "jurisdiction_missing", version: 2 }];
    const first = await submit();
    expect(first).toEqual({
      ok: false,
      error: "Set your studio's country and currency before you turn on tax collection.",
      fix: "country",
      created: { r1: "t-new-1" },
    });
  });

  it("maps a stale version to a refresh prompt", async () => {
    h.results.confirm_studio_tax_collection = [{ result: "stale", version: 5 }];
    expect(await submit()).toMatchObject({ ok: false, error: "Tax settings have changed. Refresh and review them before continuing." });
  });

  it("stops at the first refused service choice and keeps collection off", async () => {
    h.results.set_studio_tax_service_choice = [{ result: "tax_ended" }];
    expect(await submit()).toMatchObject({ ok: false, error: "That tax has ended. Choose another.", created: { r1: "t-new-1" } });
    expect(h.calls.map((c) => c.fn)).not.toContain("confirm_studio_tax_collection");
  });

  it("sends a blank registration number as none", async () => {
    expect(await submit({ draft: { ...DRAFT, registration: "  " } })).toEqual({ ok: true });
    expect(h.calls.at(-1)?.args).toMatchObject({ p_registration_number: null });
  });

  it.each([
    ["invalid_input", "Check the registration number or leave it blank."],
    ["services_undecided", "Choose a rate or Exempt for every active service."],
    ["no_taxed_service", "Assign a current or scheduled tax to an active service."],
    ["settings_missing", "Collection could not be enabled. Review the studio’s payment and tax settings."],
  ])("names the %s refusal without its code", async (result, error) => {
    h.results.confirm_studio_tax_collection = [{ result, version: 2 }];
    expect(await submit()).toEqual({ ok: false, error, created: { r1: "t-new-1" } });
  });
});
