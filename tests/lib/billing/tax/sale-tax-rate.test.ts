import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadAppointmentSaleTax,
  saleTaxBreakdown,
  taxedTotalCents,
  type AppointmentSaleTax,
} from "@/lib/billing/tax/sale-tax-rate";
import { TAX_ARCHIVED_STAFF_SERVICE_HINT, TAX_HIDDEN_SERVICE_HINT, TAX_NOT_IN_FORCE_MESSAGE, TAX_REPLACED_MESSAGE, TAX_TIMEZONE_MISSING_MESSAGE, TAX_UNAVAILABLE_MESSAGE } from "@/lib/billing/tax/refusal-messages";

const TAXED: AppointmentSaleTax = { kind: "taxed", label: "HST", rateMilliPct: 10000 };

describe("the tax on a price, added on top", () => {
  it("adds 10% to $80.00 to make $88.00", () => {
    expect(saleTaxBreakdown(8000, TAXED)).toEqual({ subtotalCents: 8000, taxCents: 800, totalCents: 8800, label: "HST" });
    expect(taxedTotalCents(8000, TAXED)).toBe(8800);
  });

  it("rounds half a cent up, as the database does", () => {
    expect(saleTaxBreakdown(5, TAXED).taxCents).toBe(1);
    expect(saleTaxBreakdown(15, TAXED).taxCents).toBe(2);
    expect(saleTaxBreakdown(4, TAXED).taxCents).toBe(0);
    expect(saleTaxBreakdown(1, { kind: "taxed", label: "HST", rateMilliPct: 13000 }).taxCents).toBe(0);
    expect(saleTaxBreakdown(200000, { kind: "taxed", label: "QST", rateMilliPct: 9975 }).taxCents).toBe(19950);
  });

  it("adds nothing when tax is off or the service is exempt", () => {
    expect(saleTaxBreakdown(8000, { kind: "off" })).toEqual({ subtotalCents: 8000, taxCents: 0, totalCents: 8000, label: null });
    expect(saleTaxBreakdown(8000, { kind: "taxed", label: null, rateMilliPct: null })).toEqual({
      subtotalCents: 8000, taxCents: 0, totalCents: 8000, label: null,
    });
  });
});

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string } | null }>;
type Read = { data: unknown; error: { code?: string } | null };
// 03:30 UTC on 2 June is still 1 June in Toronto.
const VISIT = { starts_at: "2026-06-02T03:30:00+00:00", service_id: "service-1", service: { active: true }, studio: { timezone: "America/Toronto" } };
const EXEMPT: Record<string, Read> = {
  appointments: { data: VISIT, error: null },
  studio_tax_services: { data: { choice: "exempt" }, error: null },
};
const admin = (rpc: Rpc, tables = EXEMPT) => ({
  rpc,
  from: (table: string) => {
    const q: Record<string, unknown> = {};
    q.select = q.eq = () => q;
    q.maybeSingle = async () => tables[table];
    q.then = (ok: (v: unknown) => unknown) => ok(tables[table]);
    return q;
  },
}) as never;

describe("reading the tax for a visit", () => {
  it("is off, without asking for a rate, while the studio's tax is not active", async () => {
    const calls: string[] = [];
    const load = await loadAppointmentSaleTax(
      admin(async (name) => {
        calls.push(name);
        return { data: false, error: null };
      }),
      "studio-1",
      "appointment-1",
    );
    expect(load).toEqual({ kind: "off" });
    expect(calls).toEqual(["studio_tax_active"]);
  });

  it("returns the rate and label the database would use", async () => {
    const load = await loadAppointmentSaleTax(
      admin(async (name, args) => {
        if (name === "studio_tax_active") return { data: true, error: null };
        expect(args).toEqual({ p_studio_id: "studio-1", p_appointment_id: "appointment-1" });
        return { data: [{ result: "assessed", label: "HST", rate_milli_pct: 13000 }], error: null };
      }),
      "studio-1",
      "appointment-1",
    );
    expect(load).toEqual({ kind: "taxed", label: "HST", rateMilliPct: 13000 });
  });

  it("an exempt service is taxed at nothing, not off", async () => {
    const load = await loadAppointmentSaleTax(
      admin(async (name) =>
        name === "studio_tax_active"
          ? { data: true, error: null }
          : { data: [{ result: "assessed", label: null, rate_milli_pct: null }], error: null },
      ),
      "studio-1",
      "appointment-1",
    );
    expect(load).toEqual({ kind: "taxed", label: null, rateMilliPct: null });
  });

  it("refuses, never off, when tax is active and the rate cannot be read", async () => {
    const missing = await loadAppointmentSaleTax(
      admin(async (name) =>
        name === "studio_tax_active" ? { data: true, error: null } : { data: null, error: { code: "PGRST202" } },
      ),
      "studio-1",
      "appointment-1",
    );
    expect(missing).toEqual({ kind: "refused", message: TAX_UNAVAILABLE_MESSAGE });
    const noVisit = await loadAppointmentSaleTax(admin(async () => ({ data: true, error: null })), "studio-1", null);
    expect(noVisit).toEqual({ kind: "refused", message: TAX_UNAVAILABLE_MESSAGE });
    const tz = await loadAppointmentSaleTax(
      admin(async (name) =>
        name === "studio_tax_active"
          ? { data: true, error: null }
          : { data: [{ result: "timezone_missing", label: null, rate_milli_pct: null }], error: null },
      ),
      "studio-1",
      "appointment-1",
    );
    expect(tz).toEqual({ kind: "refused", message: TAX_TIMEZONE_MISSING_MESSAGE });
  });

  it("refuses when it cannot tell whether tax is active", async () => {
    const load = await loadAppointmentSaleTax(admin(async () => ({ data: null, error: { code: "57014" } })), "studio-1", "appointment-1");
    expect(load).toEqual({ kind: "refused", message: TAX_UNAVAILABLE_MESSAGE });
  });
});

describe("no rate for the visit date", () => {
  const noRate: Rpc = async (name) =>
    name === "studio_tax_active" ? { data: true, error: null } : { data: [{ result: "assessed", label: null, rate_milli_pct: null }], error: null };
  const load = (tables: Record<string, Read>) => loadAppointmentSaleTax(admin(noRate, { ...EXEMPT, ...tables }), "studio-1", "appointment-1");
  const choice = { studio_tax_services: { data: { choice: "named_tax", studio_tax_id: "new" }, error: null } };
  const taxes = (...periods: Array<[string, string, string | null]>) => ({
    ...choice,
    studio_taxes: { data: periods.map(([id, effective_from, effective_to]) => ({ id, effective_from, effective_to })), error: null },
  });
  const named = taxes(["old", "2020-01-01", null], ["new", "2026-07-01", null]);
  const UNTAXED = { kind: "taxed", label: null, rateMilliPct: null };
  afterEach(() => vi.restoreAllMocks());

  it("is refused when the service names a tax, and says so for a hidden service", async () => {
    expect(await load(named)).toEqual({ kind: "refused", message: TAX_NOT_IN_FORCE_MESSAGE });
    expect(await load({ ...named, appointments: { data: { ...VISIT, service: { active: false } }, error: null } }))
      .toEqual({ kind: "refused", message: TAX_NOT_IN_FORCE_MESSAGE + TAX_HIDDEN_SERVICE_HINT });
  });

  it.each([["enabled", ""], ["archived", TAX_ARCHIVED_STAFF_SERVICE_HINT]])("does not send the owner to a button a staff-only service lacks (%s)", async (staff_booking, hint) => {
    expect(await load({ ...named, appointments: { data: { ...VISIT, service: { active: false, staff_booking } }, error: null } }))
      .toEqual({ kind: "refused", message: TAX_NOT_IN_FORCE_MESSAGE + hint });
  });

  it("is untaxed when the visit was before the studio's first tax started, by the studio's own date", async () => {
    expect(await load(taxes(["new", "2026-06-02", null]))).toEqual(UNTAXED);
    expect(await load(taxes(["new", "2026-06-02", null], ["other", "2026-06-01", null]))).toEqual({ kind: "refused", message: TAX_NOT_IN_FORCE_MESSAGE });
  });

  it("is untaxed when every tax had ended before the visit, or none was in force that day", async () => {
    expect(await load(taxes(["new", "2020-01-01", "2026-05-31"]))).toEqual(UNTAXED);
    expect(await load(taxes(["old", "2020-01-01", "2026-05-31"], ["new", "2026-07-01", null]))).toEqual(UNTAXED);
  });

  it("is untaxed when the service's tax ended and only a tax that ran beside it goes on", async () => {
    expect(await load(taxes(["new", "2020-01-01", "2026-05-31"], ["beside", "2020-01-01", null]))).toEqual(UNTAXED);
    expect(await load(taxes(["new", "2020-01-01", "2026-05-31"], ["beside", "2019-01-01", null]))).toEqual(UNTAXED);
  });

  it("is refused when another tax was in force, up to and including its last day", async () => {
    expect(await load(taxes(["new", "2020-01-01", "2026-05-31"], ["other", "2026-06-01", null]))).toEqual({ kind: "refused", message: TAX_REPLACED_MESSAGE });
    expect(await load(taxes(["old", "2020-01-01", "2026-06-01"], ["new", "2026-07-01", null]))).toEqual({ kind: "refused", message: TAX_NOT_IN_FORCE_MESSAGE });
  });

  it.each([
    ["the studio's taxes cannot be read", { ...choice, studio_taxes: { data: null, error: { code: "57014" } } }],
    ["the named tax is gone", taxes(["old", "2020-01-01", null])],
    ["the studio has no time zone", { ...named, appointments: { data: { ...VISIT, studio: { timezone: null } }, error: null } }],
    ["the visit cannot be read", { appointments: { data: null, error: { code: "57014" } } }],
    ["the visit is gone", { appointments: { data: null, error: null } }],
    ["the service's choice cannot be read", { studio_tax_services: { data: null, error: { code: "57014" } } }],
    ["the service's choice is gone", { studio_tax_services: { data: null, error: null } }],
  ])("is refused, never untaxed, when %s", async (_why, tables) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await load(tables)).toEqual({ kind: "refused", message: TAX_UNAVAILABLE_MESSAGE });
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe("a refused tax read leaves one log line that says why", () => {
  afterEach(() => vi.restoreAllMocks());
  const lines = async (rpc: Rpc, appointmentId: string | null = "appointment-1") => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const load = await loadAppointmentSaleTax(admin(rpc), "studio-1", appointmentId);
    const written = log.mock.calls.map(([line]) => JSON.parse(String(line)));
    log.mockRestore();
    return { kind: load.kind, lines: written };
  };
  const rate = (answer: { data: unknown; error: never | { code?: string; message?: string } | null }): Rpc =>
    async (name) => (name === "studio_tax_active" ? { data: true, error: null } : answer);
  const line = (step: string, code: string) => ({ kind: "refused", lines: [{ event: "sale_tax_read_refused", step, code }] });

  it("names the step and the cause, never the ids or the message", async () => {
    expect(await lines(async () => ({ data: null, error: { code: "", message: "TypeError: fetch failed" } as never }))).toEqual(line("active", "fetch_failed"));
    expect(await lines(rate({ data: null, error: { code: "57014", message: "secret text" } }))).toEqual(line("rate", "57014"));
    expect(await lines(rate({ data: [{ result: "service_tax_undecided" }], error: null }))).toEqual(line("rate", "service_tax_undecided"));
    expect(await lines(rate({ data: [{ result: "assessed", label: "HST", rate_milli_pct: null }], error: null }))).toEqual(line("rate", "unexpected_shape"));
    expect(await lines(rate({ data: [], error: null }))).toEqual(line("rate", "unexpected_shape"));
    expect(await lines(async () => { throw new Error("secret text"); })).toEqual(line("active", "unknown"));
  });

  it.each([
    { result: "assessed" },
    { result: "assessed", label: false, rate_milli_pct: "10000" },
    { result: "assessed", label: "HST", rate_milli_pct: 1.1 },
    { result: "assessed", label: "HST", rate_milli_pct: 0 },
    { result: "assessed", label: "HST", rate_milli_pct: 30001 },
    { result: "assessed", label: "HST", rate_milli_pct: Number.NaN },
    { result: "assessed", label: "", rate_milli_pct: 10000 },
    { result: "assessed", label: "a".repeat(51), rate_milli_pct: 10000 },
    { result: "off", label: "HST", rate_milli_pct: 10000 },
    { result: "off" },
    { result: "off", label: null },
    { result: "off", rate_milli_pct: null },
    { result: "assessed", label: " HST", rate_milli_pct: 10000 },
    { result: "assessed", label: "HST ", rate_milli_pct: 10000 },
  ])("refuses a tax row outside the sale contract (%#)", async row => {
    expect(await lines(rate({ data: [row], error: null }))).toEqual(line("rate", "unexpected_shape"));
  });

  it("does not select the first of conflicting assessments", async () => {
    const off = { result: "off", label: null, rate_milli_pct: null };
    expect(await lines(rate({ data: [off], error: null }))).toEqual({ kind: "off", lines: [] });
    const assessed = { result: "assessed", label: "HST", rate_milli_pct: 10000 };
    expect(await lines(rate({ data: [off, assessed], error: null }))).toEqual(line("rate", "unexpected_shape"));
  });

  it("recognises the full named-tax range and counts characters as the database does", async () => {
    for (const milli of [1, 30000]) {
      const row = { result: "assessed", label: "💠".repeat(50), rate_milli_pct: milli };
      expect(await lines(rate({ data: [row], error: null }))).toEqual({ kind: "taxed", lines: [] });
    }
  });

  it("restricts refusal details to results known to the tax query", async () => {
    for (const result of ["pricing_mode_unsupported", "not_found", "service_tax_undecided"]) {
      expect(await lines(rate({ data: [{ result }], error: null }))).toEqual(line("rate", result));
    }
    expect(await lines(rate({ data: [{ result: "private_input" }], error: null }))).toEqual(line("rate", "unexpected_shape"));
  });

  it("stays quiet for an answer the studio can act on, and when nothing is refused", async () => {
    expect((await lines(rate({ data: [{ result: "timezone_missing" }], error: null }))).lines).toEqual([]);
    expect((await lines(async () => ({ data: true, error: null }), null)).lines).toEqual([]);
    expect(await lines(rate({ data: [{ result: "assessed", label: null, rate_milli_pct: null }], error: null }))).toEqual({ kind: "taxed", lines: [] });
  });
});

describe("a dropped connection while the tax is read", () => {
  const dropped = { data: null, error: { code: "", message: "TypeError: fetch failed" } as never };
  const good: Rpc = async (name) =>
    name === "studio_tax_active" ? { data: true, error: null } : { data: [{ result: "assessed", label: "HST", rate_milli_pct: 13000 }], error: null };
  afterEach(() => vi.restoreAllMocks());
  const run = async (failures: Record<string, number>, failure = dropped) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const calls: string[] = [];
    const load = await loadAppointmentSaleTax(
      admin(async (name, args) => {
        calls.push(name);
        if ((failures[name] ?? 0) > 0) {
          failures[name] = failures[name]! - 1;
          return failure;
        }
        return good(name, args);
      }),
      "studio-1",
      "appointment-1",
    );
    return { load, calls, logged: log.mock.calls.length };
  };

  it("is read again, so the visit keeps its amount", async () => {
    for (const step of ["studio_tax_active", "appointment_sale_tax_rate"]) {
      const { load, calls, logged } = await run({ [step]: 1 });
      expect(load).toEqual({ kind: "taxed", label: "HST", rateMilliPct: 13000 });
      expect(calls.filter((name) => name === step)).toHaveLength(2);
      expect(logged).toBe(0);
      vi.restoreAllMocks();
    }
  });

  it("still refuses after three tries, and never counts as tax off", async () => {
    const { load, calls, logged } = await run({ studio_tax_active: 9 });
    expect(load).toEqual({ kind: "refused", message: TAX_UNAVAILABLE_MESSAGE });
    expect(calls).toHaveLength(3);
    expect(logged).toBe(1);
  });

  it("starts no new try about five seconds after the first, so a hanging connection is waited for once", async () => {
    vi.useFakeTimers();
    try {
      const triesWhenEachHangsFor = async (ms: number) => {
        let tries = 0;
        const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const load = loadAppointmentSaleTax(
          admin(async () => {
            tries += 1;
            await new Promise((resolve) => setTimeout(resolve, ms));
            return dropped;
          }),
          "studio-1",
          "appointment-1",
        );
        await vi.runAllTimersAsync();
        expect(await load).toEqual({ kind: "refused", message: TAX_UNAVAILABLE_MESSAGE });
        expect(log).toHaveBeenCalledTimes(1);
        log.mockRestore();
        return tries;
      };
      expect(await triesWhenEachHangsFor(10_000)).toBe(1);
      expect(await triesWhenEachHangsFor(4_800)).toBe(1);
      expect(await triesWhenEachHangsFor(3_000)).toBe(2);
      expect(await triesWhenEachHangsFor(100)).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry after the timer wakes past the read window", async () => {
    vi.useFakeTimers();
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let tries = 0;
    const load = loadAppointmentSaleTax(
      admin(async () => {
        tries++;
        return dropped;
      }),
      "studio-1",
      "appointment-1",
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(tries).toBe(1);
      expect(vi.getTimerCount()).toBe(1);
      clock.mockReturnValue(5000);
      await vi.advanceTimersByTimeAsync(250);
      expect(await load).toEqual({ kind: "refused", message: TAX_UNAVAILABLE_MESSAGE });
      expect(tries).toBe(1);
      expect(log).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      clock.mockRestore();
      vi.useRealTimers();
    }
  });

  it("retries a rejected fetch on the same appointment but never restarts the previous step", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const calls: [string, Record<string, unknown>][] = [];
    const result = await loadAppointmentSaleTax(
      admin(async (name, args) => {
        calls.push([name, args]);
        if (calls.length === 2) throw new TypeError("fetch failed");
        return good(name, args);
      }),
      "studio-1",
      "appointment-1",
    );
    const rateArgs = { p_studio_id: "studio-1", p_appointment_id: "appointment-1" };
    expect(calls).toEqual([
      ["studio_tax_active", { p_studio: "studio-1" }],
      ["appointment_sale_tax_rate", rateArgs],
      ["appointment_sale_tax_rate", rateArgs],
    ]);
    expect(result).toEqual({ kind: "taxed", label: "HST", rateMilliPct: 13000 });
    expect(log).not.toHaveBeenCalled();
  });

  it.each(["throw", "return"])("keeps the raw refusal out of both the result and the log (%s)", async (mode) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = { code: "57014", message: "private details", details: "private context" };
    const rpc = vi.fn(async (name: string) => {
      if (name === "studio_tax_active") return { data: true, error: null };
      if (mode === "throw") throw failure;
      return { data: [{ result: "off", label: null, rate_milli_pct: null }], error: failure };
    });
    const result = await loadAppointmentSaleTax(admin(rpc), "studio-1", "appointment-1");
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["studio_tax_active", "appointment_sale_tax_rate"]);
    expect(result).toEqual({ kind: "refused", message: TAX_UNAVAILABLE_MESSAGE });
    expect(log.mock.calls).toEqual([[JSON.stringify({ event: "sale_tax_read_refused", step: "rate", code: "57014" })]]);
  });

  it("does not treat an unrecognized service refusal as a dropped request", async () => {
    const { load, calls, logged } = await run({ studio_tax_active: 1 }, { data: null, error: { code: "service_refused" } as never });
    expect(load).toEqual({ kind: "refused", message: TAX_UNAVAILABLE_MESSAGE });
    expect(calls).toEqual(["studio_tax_active"]);
    expect(logged).toBe(1);
  });

  it("does not repeat an answer the database gave on purpose", async () => {
    const { load, calls } = await run({ studio_tax_active: 9 }, { data: null, error: { code: "57014" } as never });
    expect(load.kind).toBe("refused");
    expect(calls).toHaveLength(1);
  });
});
