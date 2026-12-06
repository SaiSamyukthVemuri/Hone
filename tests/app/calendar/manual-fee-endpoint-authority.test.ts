import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const practitioner = { id: "prac-1", role: "owner", active: true };
const studio = { id: "studio-1", timezone: "America/Toronto" };

vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner, studio }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const attemptLookup: {
  row: { charge_reason: string | null; currency?: string | null; appointment_id?: string | null; created_at?: string | null } | null;
  error: unknown;
} = { row: { charge_reason: "no_show_fee", currency: "cad", appointment_id: "appt-1", created_at: "2026-11-12T10:00:00.000Z" }, error: null };
const siblings: { rows: unknown[] | null; error: unknown } = { rows: [], error: null };

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      const chain = () => q;
      q.select = chain;
      q.eq = chain;
      q.in = chain;
      q.neq = () => Promise.resolve({ data: siblings.rows, error: siblings.error });
      q.maybeSingle = async () => ({
        data: attemptLookup.row,
        error: attemptLookup.error,
      });
      return q;
    },
  }),
}));

let livemode = false;
vi.mock("@/lib/stripe/server", () => ({
  inferStripeLivemode: () => livemode,
}));

const runCharge = vi.fn(async (_args: Record<string, unknown>) => ({
  ok: true as const,
  outcome: "charged" as const,
  attemptId: "attempt-1",
  stripePaymentIntentId: "pi_1",
  stripeChargeId: "ch_1",
}));

vi.mock("@/lib/billing/session-payment-charge", () => ({
  runSessionPaymentCharge: (args: Record<string, unknown>) => runCharge(args),
}));

import { chargeManualFeeAttemptAction } from "@/app/(app)/calendar/[id]/manual-fee-actions";

function form(shownCurrency: string | null = "cad"): FormData {
  const fd = new FormData();
  fd.set("attempt_id", "attempt-1");
  fd.set("confirm_charge", "true");
  if (shownCurrency !== null) fd.set("expected_currency", shownCurrency);
  fd.set("charge_reason", "no_show_fee");
  return fd;
}

beforeEach(() => {
  runCharge.mockClear();
  attemptLookup.row = { charge_reason: "no_show_fee", currency: "cad", appointment_id: "appt-1", created_at: "2026-11-12T10:00:00.000Z" };
  attemptLookup.error = null;
  siblings.rows = [];
  siblings.error = null;
  livemode = false;
});
afterEach(() => vi.clearAllMocks());

describe("manual-fee endpoint executes ONLY manual-fee attempts", () => {
  it("M1 a ready session_payment attempt is refused — in TEST mode too", async () => {
    attemptLookup.row = { charge_reason: "session_payment", currency: "cad", appointment_id: "appt-1", created_at: "2026-11-12T10:00:00.000Z" };
    const res = await chargeManualFeeAttemptAction(form());
    expect(res.ok).toBe(false);
    expect(runCharge).toHaveBeenCalledTimes(0);
  });

  it("M2 no_show_fee in TEST mode still executes", async () => {
    attemptLookup.row = { charge_reason: "no_show_fee", currency: "cad", appointment_id: "appt-1", created_at: "2026-11-12T10:00:00.000Z" };
    const res = await chargeManualFeeAttemptAction(form());
    expect(runCharge).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
  });

  it("M3 late_cancellation_fee in TEST mode still executes", async () => {
    attemptLookup.row = { charge_reason: "late_cancellation_fee", currency: "cad", appointment_id: "appt-1", created_at: "2026-11-12T10:00:00.000Z" };
    const res = await chargeManualFeeAttemptAction(form());
    expect(runCharge).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
  });

  it("M4 no_show_fee in LIVE mode remains held by the real hard hold", async () => {
    livemode = true;
    attemptLookup.row = { charge_reason: "no_show_fee", currency: "cad", appointment_id: "appt-1", created_at: "2026-11-12T10:00:00.000Z" };
    const res = await chargeManualFeeAttemptAction(form());
    expect(res.ok).toBe(false);
    expect(res).toMatchObject({ outcome: "blocked" });
    expect(runCharge).toHaveBeenCalledTimes(0);
  });

  it("M5 attempt lookup DB error -> blocked, runner never called", async () => {
    attemptLookup.row = null;
    attemptLookup.error = { message: "boom" };
    const res = await chargeManualFeeAttemptAction(form());
    expect(res.ok).toBe(false);
    expect(runCharge).toHaveBeenCalledTimes(0);
  });

  it("M5b a read ERROR blocks even when a row IS returned", async () => {
    attemptLookup.row = { charge_reason: "no_show_fee", currency: "cad", appointment_id: "appt-1", created_at: "2026-11-12T10:00:00.000Z" };
    attemptLookup.error = { message: "boom" };
    const res = await chargeManualFeeAttemptAction(form());
    expect(res.ok).toBe(false);
    expect(runCharge).toHaveBeenCalledTimes(0);
  });

  it("M6 attempt not found -> blocked with generic copy, runner never called", async () => {
    attemptLookup.row = null;
    const res = await chargeManualFeeAttemptAction(form());
    expect(res.ok).toBe(false);
    expect(runCharge).toHaveBeenCalledTimes(0);
    const msg = "error" in res ? res.error : "";
    expect(msg).not.toMatch(/session_payment|charge_reason|studio|attempt-1/i);
  });

  it("M7 an unknown/unsupported charge reason is refused", async () => {
    for (const reason of ["refund", "subscription", "", "SESSION_PAYMENT"]) {
      runCharge.mockClear();
      attemptLookup.row = { charge_reason: reason, currency: "cad", appointment_id: "appt-1", created_at: "2026-11-12T10:00:00.000Z" };
      const res = await chargeManualFeeAttemptAction(form());
      expect(res.ok, reason).toBe(false);
      expect(runCharge, reason).toHaveBeenCalledTimes(0);
    }
    runCharge.mockClear();
    attemptLookup.row = { charge_reason: null, currency: "cad", appointment_id: "appt-1", created_at: "2026-11-12T10:00:00.000Z" };
    const res = await chargeManualFeeAttemptAction(form());
    expect(res.ok).toBe(false);
    expect(runCharge).toHaveBeenCalledTimes(0);
  });

  it("M8 the GLOBAL live allowlist permitting session_payment does not admit it here", async () => {
    for (const mode of [false, true]) {
      livemode = mode;
      runCharge.mockClear();
      attemptLookup.row = { charge_reason: "session_payment", currency: "cad", appointment_id: "appt-1", created_at: "2026-11-12T10:00:00.000Z" };
      const res = await chargeManualFeeAttemptAction(form());
      expect(res.ok, `livemode=${mode}`).toBe(false);
      expect(runCharge, `livemode=${mode}`).toHaveBeenCalledTimes(0);
    }
    const { liveChargeReasonBlockMessage } = await import(
      "@/lib/billing/live-charge-reason-allowlist"
    );
    expect(liveChargeReasonBlockMessage("session_payment", true)).toBeNull();
  });
});

describe("execution entry-point census", () => {
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".next" || name === ".git") continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.tsx?$/.test(name)) out.push(full);
    }
    return out;
  }

  it("runSessionPaymentCharge has exactly TWO runtime call sites, both documented", () => {
    const roots = ["app", "lib", "components"];
    const callers: string[] = [];
    for (const root of roots) {
      for (const file of walk(join(process.cwd(), root))) {
        const src = readFileSync(file, "utf8")
          .split("\n")
          .filter((l) => !/^\s*\/\//.test(l) && !/^\s*\*/.test(l))
          .join("\n");
        const calls = src.match(/(?<!function )runSessionPaymentCharge\(/g) ?? [];
        const isDeclaration = /export async function runSessionPaymentCharge\(/.test(
          src,
        );
        const n = calls.length - (isDeclaration ? 1 : 0);
        for (let i = 0; i < n; i++) {
          callers.push(file.replace(`${process.cwd()}/`, ""));
        }
      }
    }
    expect(callers.sort()).toEqual([
      "app/(app)/calendar/[id]/manual-fee-actions.ts",
      "app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts",
    ]);
  });

  it("each caller enforces its OWN endpoint authority before the runner", () => {
    const SESSION = readFileSync(
      join(
        process.cwd(),
        "app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts",
      ),
      "utf8",
    );
    const MANUAL = readFileSync(
      join(process.cwd(), "app/(app)/calendar/[id]/manual-fee-actions.ts"),
      "utf8",
    );
    const sIdx = SESSION.indexOf("decideExecutionPricingPermission(");
    const sRun = SESSION.indexOf("await runSessionPaymentCharge({");
    expect(sIdx).toBeGreaterThan(-1);
    expect(sRun).toBeGreaterThan(sIdx);

    const mIdx = MANUAL.indexOf("isManualFeeChargeReason(");
    const mRun = MANUAL.indexOf("await runSessionPaymentCharge({");
    expect(mIdx).toBeGreaterThan(-1);
    expect(mRun).toBeGreaterThan(mIdx);
    expect(MANUAL).not.toMatch(/decideExecutionPricingPermission/);
  });
});

describe("manual-fee charge confirms the persisted attempt currency", () => {
  it("usd fee attempt, usd shown: executes (control)", async () => {
    attemptLookup.row = { charge_reason: "no_show_fee", currency: "usd", appointment_id: "appt-1", created_at: "2026-11-12T10:00:00.000Z" };
    const res = await chargeManualFeeAttemptAction(form("usd"));
    expect(res.ok).toBe(true);
    expect(runCharge).toHaveBeenCalledTimes(1);
  });
  it.each([["cad"], ["eur"], [""], [null]] as const)("usd fee attempt but %j shown: refused, runner never called", async (shown) => {
    attemptLookup.row = { charge_reason: "no_show_fee", currency: "usd", appointment_id: "appt-1", created_at: "2026-11-12T10:00:00.000Z" };
    const res = await chargeManualFeeAttemptAction(form(shown));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/currency shown for this fee no longer matches/i);
    expect(runCharge).toHaveBeenCalledTimes(0);
  });
  it.each([["eur"], [null], ["USD"]] as const)("stored currency %j: refused as unverifiable, runner never called", async (stored) => {
    attemptLookup.row = { charge_reason: "late_cancellation_fee", currency: stored };
    const res = await chargeManualFeeAttemptAction(form("usd"));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/currency of this fee could not be verified/i);
    expect(runCharge).toHaveBeenCalledTimes(0);
  });
});

describe("one manual fee per appointment: the execute action re-checks just before the claim", () => {
  const sib = (over: Record<string, unknown>) => ({
    id: "sib-1", charge_reason: "late_cancellation_fee", status: "succeeded", created_at: "2026-11-12T09:00:00.000Z",
    failure_code: null, stripe_payment_intent_id: "pi_s", charged_at: "2026-11-12T09:01:00.000Z", updated_at: "2026-11-12T09:01:00.000Z", ...over,
  });
  async function run() {
    const fd = new FormData();
    fd.set("attempt_id", "attempt-1");
    fd.set("confirm_charge", "true");
    fd.set("expected_currency", "cad");
    return chargeManualFeeAttemptAction(fd);
  }
  it("a succeeded fee of the OTHER type refuses, and the shared runner is never reached", async () => {
    runCharge.mockClear();
    siblings.rows = [sib({})];
    const r = await run();
    expect(r.ok).toBe(false);
    expect(runCharge).not.toHaveBeenCalled();
    siblings.rows = [];
  });
  it("an EARLIER ready rival refuses (the later of two raced prepares); a failed rival does not", async () => {
    runCharge.mockClear();
    siblings.rows = [sib({ status: "ready", stripe_payment_intent_id: null, charged_at: null })];
    expect((await run()).ok).toBe(false);
    expect(runCharge).not.toHaveBeenCalled();
    siblings.rows = [sib({ status: "failed", failure_code: "card_declined", stripe_status: "canceled", stripe_charge_id: null, charged_at: null })];
    expect((await run()).ok).toBe(true);
    expect(runCharge).toHaveBeenCalledTimes(1);
    siblings.rows = [];
  });
  it("FAIL-CLOSED: an unreadable sibling history refuses, never charges", async () => {
    runCharge.mockClear();
    siblings.rows = null;
    siblings.error = { code: "XX000" };
    expect((await run()).ok).toBe(false);
    expect(runCharge).not.toHaveBeenCalled();
    siblings.rows = [];
    siblings.error = null;
  });
});
