import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "owner" as string,
  rollout: { data: true as unknown, error: null as unknown },
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  result: [{ result: "created", studio_tax_id: "t1" }] as unknown,
  rpcError: null as unknown,
  tables: {} as Record<string, { data: unknown; error: unknown }>,
  reads: [] as Array<{ table: string; columns: string; filters: Array<[string, string, unknown]> }>,
}));
const revalidate = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p1", role: h.role }, studio: { id: "s1", timezone: "America/Toronto" } }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: async () => h.rollout }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      h.calls.push({ fn, args });
      return { data: h.result, error: h.rpcError };
    },
    from: (table: string) => {
      const read = { table, columns: "", filters: [] as Array<[string, string, unknown]> };
      h.reads.push(read);
      const q: Record<string, unknown> = {
        select: (columns: string) => { read.columns = columns; return q; },
        eq: (c: string, v: unknown) => { read.filters.push(["eq", c, v]); return q; },
        in: (c: string, v: unknown) => { read.filters.push(["in", c, v]); return q; },
        order: () => q,
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          Promise.resolve(h.tables[table] ?? { data: null, error: { code: "x" } }).then(resolve, reject),
      };
      return q;
    },
  }),
}));

const { changeStudioTaxRateAction, disableTaxCollectionAction, confirmTaxCollectionAction, createStudioTaxAction, endStudioTaxAction, withdrawStudioTaxAction, setServiceTaxAction } = await import("@/app/(app)/settings/payments/tax-actions");
const { taxCardRows } = await import("@/lib/billing/tax/settings-card");

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}
const VALID = { label: "HST", rate: "13", effective_from: "2027-01-01", rate_confirmed: "on" };

beforeEach(() => {
  h.role = "owner";
  h.rollout = { data: true, error: null };
  h.calls = [];
  h.result = [{ result: "created", studio_tax_id: "t1" }];
  h.rpcError = null;
  h.tables = {};
  h.reads = [];
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-07T15:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("createStudioTaxAction", () => {
  it("creates the tax through create_studio_tax with the parsed rate", async () => {
    expect(await createStudioTaxAction(form({ ...VALID, rate: "9.975" }))).toEqual({ ok: true });
    expect(revalidate).toHaveBeenCalledWith("/settings/payments/taxes");
    expect(h.calls).toEqual([{ fn: "create_studio_tax", args: { p_studio_id: "s1", p_label: "HST", p_rate_milli_pct: 9975, p_effective_from: "2027-01-01", p_rate_confirmed: true } }]);
  });

  it("refuses a rate the owner has not confirmed, on the server, without calling the command (Sam, 7 Dec (b))", async () => {
    const unconfirmed: Record<string, string> = { ...VALID };
    delete unconfirmed.rate_confirmed;
    for (const fields of [unconfirmed, { ...VALID, rate_confirmed: "" }, { ...VALID, rate_confirmed: "off" }]) {
      expect(await createStudioTaxAction(form(fields))).toEqual({ ok: false, error: "Confirm that the rate is correct before saving." });
    }
    expect(h.calls).toEqual([]);
  });

  it("shows the confirmation message when the command answers not_confirmed", async () => {
    h.result = [{ result: "not_confirmed", studio_tax_id: null }];
    expect(await createStudioTaxAction(form(VALID))).toEqual({ ok: false, error: "Confirm that the rate is correct before saving." });
  });

  it("refuses a practitioner who is not the owner, on the server, without calling the command", async () => {
    h.role = "practitioner";
    const r = await createStudioTaxAction(form(VALID));
    expect(r.ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("refuses when the studio_taxes rollout is off or cannot be read", async () => {
    h.rollout = { data: false, error: null };
    expect((await createStudioTaxAction(form(VALID))).ok).toBe(false);
    h.rollout = { data: null, error: { message: "boom" } };
    expect((await createStudioTaxAction(form(VALID))).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it.each(["0", "30.001", "abc", "13.0001", "-5", ""])("refuses the rate %j", async (rate) => {
    const r = await createStudioTaxAction(form({ ...VALID, rate }));
    expect(r).toEqual({ ok: false, error: "Enter a rate between 0.001% and 30%, with up to three decimals." });
    expect(h.calls).toEqual([]);
  });

  it("refuses a missing label or one over 50 characters", async () => {
    expect((await createStudioTaxAction(form({ ...VALID, label: "  " }))).ok).toBe(false);
    expect((await createStudioTaxAction(form({ ...VALID, label: "x".repeat(51) }))).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("refuses a start date that is not a real date", async () => {
    expect((await createStudioTaxAction(form({ ...VALID, effective_from: "2027-02-30" }))).ok).toBe(false);
    expect((await createStudioTaxAction(form({ ...VALID, effective_from: "" }))).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("allows a start date in the past", async () => {
    expect(await createStudioTaxAction(form({ ...VALID, effective_from: "2026-01-01" }))).toEqual({ ok: true });
    expect(h.calls[0].args.p_effective_from).toBe("2026-01-01");
  });

  it("reports the command's own refusal", async () => {
    h.result = [{ result: "not_owner", studio_tax_id: null }];
    expect((await createStudioTaxAction(form(VALID))).ok).toBe(false);
    h.result = null;
    h.rpcError = { code: "x" };
    expect((await createStudioTaxAction(form(VALID))).ok).toBe(false);
  });
});

describe("endStudioTaxAction", () => {
  const current = { id: "t1", label: "Studio tax", rate_milli_pct: 9975, effective_from: "2026-01-01", effective_to: null };

  it("ends the tax yesterday in the studio's timezone, so it is no longer on the card today", async () => {
    h.result = [{ result: "ended" }];
    expect(await endStudioTaxAction(form({ studio_tax_id: "t1" }))).toEqual({ ok: true });
    expect(h.calls).toEqual([{ fn: "end_studio_tax", args: { p_studio_id: "s1", p_studio_tax_id: "t1", p_effective_to: "2026-12-06" } }]);
    const endedTo = h.calls[0].args.p_effective_to as string;
    expect(taxCardRows([current], new Date(), "America/Toronto")).toHaveLength(1);
    expect(taxCardRows([{ ...current, effective_to: endedTo }], new Date(), "America/Toronto")).toEqual([]);
  });

  it("takes yesterday in the studio's timezone, not UTC's", async () => {
    vi.setSystemTime(new Date("2026-12-08T03:00:00Z"));
    h.result = [{ result: "ended" }];
    await endStudioTaxAction(form({ studio_tax_id: "t1" }));
    expect(h.calls[0].args.p_effective_to).toBe("2026-12-06");
  });

  it("refuses a practitioner who is not the owner, on the server, without calling the command", async () => {
    h.role = "practitioner";
    expect((await endStudioTaxAction(form({ studio_tax_id: "t1" }))).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("refuses when the rollout is off", async () => {
    h.rollout = { data: false, error: null };
    expect((await endStudioTaxAction(form({ studio_tax_id: "t1" }))).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("explains that a tax which has not started yet cannot be ended", async () => {
    h.result = [{ result: "invalid_input" }];
    expect(await endStudioTaxAction(form({ studio_tax_id: "t1" }))).toEqual({
      ok: false,
      error: "A tax can be ended only after its start date.",
    });
  });
});

describe("withdrawStudioTaxAction", () => {
  it("withdraws a tax that has not started through withdraw_studio_tax", async () => {
    h.result = [{ result: "withdrawn" }];
    expect(await withdrawStudioTaxAction(form({ studio_tax_id: "t1" }))).toEqual({ ok: true });
    expect(h.calls).toEqual([{ fn: "withdraw_studio_tax", args: { p_studio_id: "s1", p_studio_tax_id: "t1" } }]);
  });

  it("refuses a practitioner who is not the owner, on the server, without calling the command", async () => {
    h.role = "practitioner";
    expect((await withdrawStudioTaxAction(form({ studio_tax_id: "t1" }))).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("refuses when the rollout is off", async () => {
    h.rollout = { data: false, error: null };
    expect((await withdrawStudioTaxAction(form({ studio_tax_id: "t1" }))).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("explains a tax that has started, and one a service still uses", async () => {
    h.result = [{ result: "started" }];
    expect(await withdrawStudioTaxAction(form({ studio_tax_id: "t1" }))).toEqual({ ok: false, error: "This tax has already started. End it instead." });
    h.result = [{ result: "in_use" }];
    expect(await withdrawStudioTaxAction(form({ studio_tax_id: "t1" }))).toEqual({ ok: false, error: "A service still uses this tax. Change that service first." });
  });

  it("names the service that still uses the tax, and says when it is hidden from booking and so not on this card (review P2)", async () => {
    h.result = [{ result: "in_use" }];
    h.tables = {
      studio_tax_services: { data: [{ service_id: "svc-2" }], error: null },
      services: { data: [{ name: "Peel", active: false }], error: null },
    };
    expect(await withdrawStudioTaxAction(form({ studio_tax_id: "t1" }))).toEqual({
      ok: false,
      error: "Still used by Peel (hidden from booking). Change that service's tax first. To change a hidden service, choose Show in booking in Settings → Services first.",
    });
    expect(h.reads).toEqual([
      { table: "studio_tax_services", columns: "service_id", filters: [["eq", "studio_id", "s1"], ["eq", "studio_tax_id", "t1"]] },
      { table: "services", columns: "name, active", filters: [["eq", "studio_id", "s1"], ["in", "id", ["svc-2"]]] },
    ]);
  });

  it("names every active service that still uses the tax, without the hidden-service hint", async () => {
    h.result = [{ result: "in_use" }];
    h.tables = {
      studio_tax_services: { data: [{ service_id: "svc-1" }, { service_id: "svc-3" }], error: null },
      services: { data: [{ name: "Facial", active: true }, { name: "Massage", active: true }], error: null },
    };
    expect(await withdrawStudioTaxAction(form({ studio_tax_id: "t1" }))).toEqual({
      ok: false,
      error: "Still used by Facial, Massage. Change those services' tax first.",
    });
  });

  it("reads no service before the command answers in_use", async () => {
    h.result = [{ result: "withdrawn" }];
    await withdrawStudioTaxAction(form({ studio_tax_id: "t1" }));
    h.role = "practitioner";
    await withdrawStudioTaxAction(form({ studio_tax_id: "t1" }));
    expect(h.reads).toEqual([]);
  });
});

describe("setServiceTaxAction (Sam, 7 Dec: taxed on top, or not taxed)", () => {
  it("taxes a service with the chosen tax, always added on top of the price", async () => {
    h.result = [{ result: "saved" }];
    expect(await setServiceTaxAction(form({ service_id: "svc-1", studio_tax_id: "t1" }))).toEqual({ ok: true });
    expect(h.calls).toEqual([{ fn: "set_studio_tax_service_choice",
      args: { p_studio_id: "s1", p_service_id: "svc-1", p_choice: "named_tax", p_studio_tax_id: "t1", p_pricing_mode: "exclusive" } }]);
  });

  it("marks a service not taxed", async () => {
    h.result = [{ result: "saved" }];
    expect(await setServiceTaxAction(form({ service_id: "svc-1", studio_tax_id: "exempt" }))).toEqual({ ok: true });
    expect(h.calls[0].args).toEqual({ p_studio_id: "s1", p_service_id: "svc-1", p_choice: "exempt", p_studio_tax_id: null, p_pricing_mode: null });
  });

  it("refuses an empty choice (the 'Choose…' placeholder) without calling the command (review P2)", async () => {
    for (const studio_tax_id of ["", "  "]) {
      expect(await setServiceTaxAction(form({ service_id: "svc-1", studio_tax_id }))).toEqual({ ok: false, error: "We couldn't save the tax. Please try again." });
    }
    expect(await setServiceTaxAction(form({ service_id: "svc-1" }))).toEqual({ ok: false, error: "We couldn't save the tax. Please try again." });
    expect(h.calls).toEqual([]);
  });

  it("never writes 'included in price', whatever the form posts", async () => {
    h.result = [{ result: "saved" }];
    await setServiceTaxAction(form({ service_id: "svc-1", studio_tax_id: "t1", pricing_mode: "inclusive" }));
    expect(h.calls[0].args.p_pricing_mode).toBe("exclusive");
  });

  it("refuses a practitioner who is not the owner, on the server, without calling the command", async () => {
    h.role = "practitioner";
    expect((await setServiceTaxAction(form({ service_id: "svc-1", studio_tax_id: "t1" }))).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("refuses when the rollout is off", async () => {
    h.rollout = { data: false, error: null };
    expect((await setServiceTaxAction(form({ service_id: "svc-1", studio_tax_id: "t1" }))).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("explains a tax that has ended", async () => {
    h.result = [{ result: "tax_ended" }];
    expect(await setServiceTaxAction(form({ service_id: "svc-1", studio_tax_id: "t1" }))).toEqual({ ok: false, error: "That tax has ended. Choose another." });
  });
});

describe("Owner responsibility for studio tax", () => {
  const accepted = { responsibility: "on", version: "0" };
  it("disables only the current studio at its expected version, even during a platform stop", async () => {
    h.rollout.data = false;
    h.result = [{ result: "off" }];
    expect(await disableTaxCollectionAction(form({ version: "3", disable: "on", studio_id: "other" }))).toEqual({ ok: true });
    expect(h.calls).toEqual([{ fn: "set_studio_tax_collection", args: {
      p_studio_id: "s1", p_expected_version: 3, p_on: false,
    } }]);
  });
  it("rejects unconfirmed, stale or non-owner disable requests", async () => {
    const fields = { version: "3", disable: "on" };
    expect((await disableTaxCollectionAction(form({ version: "3" }))).ok).toBe(false);
    h.role = "practitioner";
    expect((await disableTaxCollectionAction(form(fields))).ok).toBe(false);
    expect(h.calls).toEqual([]);
    h.role = "owner";
    h.result = [{ result: "stale" }];
    expect((await disableTaxCollectionAction(form(fields))).ok).toBe(false);
  });
  it("uses the owner studio, sends null for blank registration and requires a version", async () => {
    h.result = [{ result: "on", version: 3 }];
    expect(await confirmTaxCollectionAction(form({ ...accepted, registration: "  ", studio_id: "other" }))).toEqual({ ok: true });
    expect(h.calls).toEqual([{ fn: "confirm_studio_tax_collection", args: {
      p_studio_id: "s1", p_expected_version: 0, p_registration_number: null, p_accept_responsibility: true,
    } }]);
  });
  it("blocks missing consent, stale inputs, non-owners and unavailable studios", async () => {
    for (const fields of [{ ...accepted, responsibility: "" }, { ...accepted, version: "" }]) {
      expect((await confirmTaxCollectionAction(form(fields))).ok).toBe(false);
    }
    h.role = "practitioner";
    expect((await confirmTaxCollectionAction(form(accepted))).ok).toBe(false);
    h.role = "owner";
    h.rollout.data = false;
    expect((await confirmTaxCollectionAction(form(accepted))).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });
  it("does not treat a stale settings result as success", async () => {
    h.result = [{ result: "stale" }];
    expect((await confirmTaxCollectionAction(form(accepted))).ok).toBe(false);
  });
});

describe("changeStudioTaxRateAction (D-4: a rate change is a new version of the same tax, HON-137)", () => {
  const CHANGE = { studio_tax_id: "t1", rate: "15", effective_from: "2027-01-01", rate_confirmed: "on" };
  it("changes the rate through change_studio_tax_rate with the parsed rate and start date", async () => {
    h.result = [{ result: "changed", studio_tax_id: "t2" }];
    expect(await changeStudioTaxRateAction(form(CHANGE))).toEqual({ ok: true });
    expect(revalidate).toHaveBeenCalledWith("/settings/payments/taxes");
    expect(h.calls).toEqual([{ fn: "change_studio_tax_rate", args: { p_studio_id: "s1", p_studio_tax_id: "t1", p_rate_milli_pct: 15000, p_effective_from: "2027-01-01", p_rate_confirmed: true } }]);
  });
  it("refuses an unconfirmed rate, a bad rate, a bad date, a missing tax or a non-owner without calling the command", async () => {
    const unconfirmed: Record<string, string> = { ...CHANGE };
    delete unconfirmed.rate_confirmed;
    expect(await changeStudioTaxRateAction(form(unconfirmed))).toEqual({ ok: false, error: "Confirm that the rate is correct before saving." });
    expect((await changeStudioTaxRateAction(form({ ...CHANGE, rate: "31" }))).ok).toBe(false);
    expect((await changeStudioTaxRateAction(form({ ...CHANGE, effective_from: "2027-02-30" }))).ok).toBe(false);
    expect((await changeStudioTaxRateAction(form({ ...CHANGE, studio_tax_id: "" }))).ok).toBe(false);
    h.role = "practitioner";
    expect((await changeStudioTaxRateAction(form(CHANGE))).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });
  it("explains each refusal from the command", async () => {
    for (const [result, error] of [
      ["invalid_input", "The new rate must start after the current rate started."],
      ["already_ended", "This rate has already ended. Add a new rate instead."],
      ["not_confirmed", "Confirm that the rate is correct before saving."],
      ["not_found", "We couldn't save the tax. Please try again."],
    ] as const) {
      h.result = [{ result, studio_tax_id: null }];
      expect(await changeStudioTaxRateAction(form(CHANGE))).toEqual({ ok: false, error });
    }
    h.result = null;
    h.rpcError = { code: "x" };
    expect(await changeStudioTaxRateAction(form(CHANGE))).toEqual({ ok: false, error: "We couldn't save the tax. Please try again." });
  });
});
