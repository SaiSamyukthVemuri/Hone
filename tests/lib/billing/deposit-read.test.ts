import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FAKE_DEPOSIT_ENTRIES, FAKE_DEPOSITS, fakeDepositReads } from "@/lib/stripe/e2e-fake-deposits";

const h = vi.hoisted(() => ({
  binding: { bound: true, accountId: "acct_synth_a", recorded: "CA" } as unknown,
  livemode: false,
  stripeFor: [] as unknown[][],
  calls: [] as Array<{ method: string; params: unknown; opts: Record<string, unknown> }>,
  payouts: { list: null as unknown, retrieve: null as unknown },
  entries: null as unknown,
  rows: {} as Record<string, unknown>,
  queries: [] as Array<{ table: string; select: string; filters: unknown[][] }>,
}));

vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => h.livemode }));
vi.mock("@/lib/stripe/studio-platform", () => ({ readAccountBinding: async () => h.binding }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({
  getSessionPaymentStripe: async (...args: unknown[]) => {
    h.stripeFor.push(args);
    const run = (method: string, impl: () => unknown) => async (params: unknown, second: unknown, third?: unknown) => {
      h.calls.push({ method, params, opts: (third ?? second) as Record<string, unknown> });
      const v = (impl() as (p: unknown) => unknown)(params);
      return v;
    };
    return {
      payouts: { list: run("payouts.list", () => h.payouts.list), retrieve: run("payouts.retrieve", () => h.payouts.retrieve) },
      balanceTransactions: { list: run("balanceTransactions.list", () => h.entries) },
    };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      select: (select: string) => {
        const q = { table, select, filters: [] as unknown[][] };
        h.queries.push(q);
        const chain = {
          eq: (...a: unknown[]) => { q.filters.push(["eq", ...a]); return chain; },
          in: (col: string, ids: string[]) => {
            q.filters.push(["in", col, ids]);
            const key = `${table}.${col}`;
            const rows = h.rows[key];
            return Promise.resolve(rows === "error" ? { data: null, error: { code: "x" } } : { data: ((rows ?? []) as Array<Record<string, unknown>>).filter((r) => ids.includes(r[col] as string)), error: null });
          },
        };
        return chain;
      },
    }),
  }),
}));

import { loadDeposit, loadDeposits, MAX_ENTRY_CALLS } from "@/lib/billing/deposit-read";

const OWNER = { role: "owner" };
const STUDIO = { id: "studio-a" };
const paged = (all: ReadonlyArray<{ id: string }>) => (p: { limit: number; starting_after?: string }) => {
  const from = p.starting_after ? all.findIndex((x) => x.id === p.starting_after) + 1 : 0;
  return { data: all.slice(from, from + p.limit), has_more: from + p.limit < all.length };
};

beforeEach(() => {
  vi.stubEnv("HONE_STRIPE_DEPOSITS_ENABLED", "true");
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.binding = { bound: true, accountId: "acct_synth_a", recorded: "CA" };
  h.livemode = false;
  h.stripeFor.length = 0;
  h.calls.length = 0;
  h.queries.length = 0;
  h.payouts.list = paged(FAKE_DEPOSITS);
  h.payouts.retrieve = (id: string) => {
    const hit = FAKE_DEPOSITS.find((p) => p.id === id);
    if (!hit) throw Object.assign(new Error("secret detail"), { code: "resource_missing" });
    return hit;
  };
  h.entries = fakeDepositReads.balanceTransactions.list;
  h.rows = {
    "payment_charge_attempts.stripe_charge_id": [
      { client_id: "c1", amount_cents: 11_300, currency: "cad", status: "succeeded", stripe_charge_id: "ch_synth_e1" },
      { client_id: "c2", amount_cents: 8_000, currency: "cad", status: "succeeded", stripe_charge_id: "ch_synth_e2" },
      { client_id: "c2", amount_cents: 14_125, currency: "cad", status: "succeeded", stripe_charge_id: "ch_synth_e3" },
    ],
    "payment_charge_attempts.stripe_refund_id": [{ client_id: "c2", refund_amount_cents: 9_999, currency: "cad", refund_status: "succeeded", stripe_refund_id: "re_synth_e4" }],
    "payment_refunds.stripe_refund_id": [{ attempt_id: "a3", amount_cents: 6_000, currency: "cad", status: "succeeded", stripe_refund_id: "re_synth_e4" }],
    "payment_charge_attempts.id": [{ id: "a3", client_id: "c2" }],
    "clients.id": [{ id: "c1", name: "Sample Client One", preferred_name: null }, { id: "c2", name: "Sample Client Two", preferred_name: "Sam" }],
  };
});

describe("who can read a deposit", () => {
  it("refuses anyone but the owner, and everyone while the switch is off, before any read", async () => {
    for (const role of ["practitioner", "admin", ""]) {
      expect(await loadDeposits({ role }, STUDIO, null)).toEqual({ access: "refused" });
      expect(await loadDeposit({ role }, STUDIO, "po_synth_everyday")).toEqual({ access: "refused" });
    }
    for (const v of ["", "false", "1", "TRUE"]) {
      vi.stubEnv("HONE_STRIPE_DEPOSITS_ENABLED", v);
      expect(await loadDeposits(OWNER, STUDIO, null)).toEqual({ access: "refused" });
      expect(await loadDeposit(OWNER, STUDIO, "po_synth_everyday")).toEqual({ access: "refused" });
    }
    expect(h.stripeFor).toEqual([]);
    expect(h.queries).toEqual([]);
  });

  it("every Stripe read names the studio's own connected account", async () => {
    await loadDeposits(OWNER, STUDIO, null);
    await loadDeposit(OWNER, STUDIO, "po_synth_everyday");
    expect(h.stripeFor.every((a) => a[0] === "studio-a" && a[1] === "existing_account" && (a[2] as { accountId: string }).accountId === "acct_synth_a")).toBe(true);
    expect(h.calls.map((c) => c.method)).toEqual(["payouts.list", "payouts.retrieve", "balanceTransactions.list"]);
    for (const c of h.calls) expect(c.opts.stripeAccount).toBe("acct_synth_a");
  });

  it("reads Hone's records only inside the studio and the same mode", async () => {
    await loadDeposit(OWNER, STUDIO, "po_synth_everyday");
    expect(h.queries.length).toBeGreaterThanOrEqual(5);
    for (const q of h.queries) expect(q.filters, q.table).toContainEqual(["eq", "studio_id", "studio-a"]);
    for (const q of h.queries.filter((x) => /stripe_/.test(x.select) && x.table === "payment_charge_attempts")) expect(q.filters).toContainEqual(["eq", "stripe_livemode", false]);
  });
});

describe("one deposit", () => {
  it("adds up, matches Hone, and takes each refund from the refund ledger", async () => {
    const r = await loadDeposit(OWNER, STUDIO, "po_synth_everyday");
    if (r.access !== "granted" || !r.ok || !r.detail) throw new Error("expected a deposit");
    expect(r.detail.explanation.unresolvedCents).toBe(0);
    expect(r.detail.check).toEqual({ matched: 4, issues: [], notes: [] });
    expect(r.detail.clientOf.ch_synth_e1).toEqual({ id: "c1", displayName: "Sample Client One" });
    expect(r.detail.clientOf.re_synth_e4).toEqual({ id: "c2", displayName: "Sam" });
  });

  describe("a refund that is not in the refund ledger under its own id", () => {
    const REVIEW = { attempt_id: "a3", amount_cents: 6_000, currency: "cad", stripe_refund_status: "succeeded", resolved_at: null, closed_code: null, stripe_refund_id: "re_synth_e4" };
    const read = async () => {
      const r = await loadDeposit(OWNER, STUDIO, "po_synth_everyday");
      if (r.access !== "granted" || !r.ok || !r.detail?.check) throw new Error("expected a checked deposit");
      return { ...r.detail.check, client: r.detail.clientOf.re_synth_e4 };
    };
    const wholePayment = (over: object) => {
      h.rows["payment_charge_attempts.stripe_charge_id"] = (h.rows["payment_charge_attempts.stripe_charge_id"] as Array<{ stripe_charge_id: string }>).map((r) => (r.stripe_charge_id === "ch_synth_e2" ? { ...r, refund_status: "succeeded", refund_amount_cents: 8_000, ...over } : r));
    };
    beforeEach(() => {
      h.rows["payment_charge_attempts.stripe_refund_id"] = [];
      h.rows["payment_refunds.stripe_refund_id"] = [];
    });

    it("one made in Stripe that waits for the owner is known, with its client", async () => {
      h.rows["payment_refund_reviews.stripe_refund_id"] = [REVIEW];
      const check = await read();
      expect(check.issues.map((i) => [i.kind, i.honeCents])).toEqual([["to_confirm", 6_000]]);
      expect(check.client).toEqual({ id: "c2", displayName: "Sam" });
    });

    it("a closed review keeps its outcome: failed, or covered by the full refund", async () => {
      h.rows["payment_refund_reviews.stripe_refund_id"] = [{ ...REVIEW, stripe_refund_status: "failed", resolved_at: "2026-12-12T00:00:00Z", closed_code: "auto_failed" }];
      expect((await read()).issues.map((i) => [i.kind, i.honeState])).toEqual([["status_differs", "failed"]]);
      h.rows["payment_refund_reviews.stripe_refund_id"] = [{ ...REVIEW, resolved_at: "2026-12-12T00:00:00Z", closed_code: "auto_recorded" }];
      expect(await read()).toMatchObject({ matched: 4, issues: [], notes: [] });
    });

    it("the refund ledger wins over a review of the same refund", async () => {
      h.rows["payment_refund_reviews.stripe_refund_id"] = [REVIEW];
      h.rows["payment_refunds.stripe_refund_id"] = [{ attempt_id: "a3", amount_cents: 6_000, currency: "cad", status: "succeeded", stripe_refund_id: "re_synth_e4" }];
      expect(await read()).toMatchObject({ matched: 4, issues: [] });
    });

    it("one of several that returned a whole payment is not called missing", async () => {
      wholePayment({});
      const check = await read();
      expect(check).toMatchObject({ matched: 4, issues: [], notes: [{ entryId: "txn_synth_e4", kind: "payment_refunded" }] });
      expect(check.client).toEqual({ id: "c2", displayName: "Sam" });
    });

    it("a refund with its own record is compared on that record, even when the payment is fully refunded", async () => {
      wholePayment({});
      h.rows["payment_refunds.stripe_refund_id"] = [{ attempt_id: "a3", amount_cents: 5_000, currency: "cad", status: "succeeded", stripe_refund_id: "re_synth_e4" }];
      expect((await read()).issues.map((i) => [i.kind, i.honeCents])).toEqual([["amount_differs", 5_000]]);
    });

    it("a payment Hone does not show as fully refunded leaves the refund unrecorded", async () => {
      for (const over of [{ refund_status: null, refund_amount_cents: null }, { refund_status: "pending_stripe" }, { refund_status: "failed" }, { refund_amount_cents: 2_000 }]) {
        wholePayment(over);
        expect((await read()).issues.map((i) => i.kind), JSON.stringify(over)).toEqual(["not_in_hone"]);
      }
    });

    it("a refund that failed, and was then made in full in Stripe, is failed under its own id", async () => {
      const row = { refund_status: "succeeded", status: "succeeded", stripe_refund_status: "failed", stripe_refund_id: "re_synth_e4", currency: "cad" };
      const own = fakeDepositReads.balanceTransactions.list;
      const asFailure = async (p: Parameters<typeof own>[0]) => {
        const page = await own(p);
        return { ...page, data: page.data.map((e) => (e.type === "refund" ? { ...e, type: "refund_failure", amount: 6_000, net: 6_000 } : e)) };
      };
      wholePayment({});
      for (const outcome of ["failed", "canceled"]) for (const stored of ["payment_charge_attempts.stripe_refund_id", "payment_refunds.stripe_refund_id"]) {
        h.rows["payment_charge_attempts.stripe_refund_id"] = [];
        h.rows["payment_refunds.stripe_refund_id"] = [];
        h.rows[stored] = [{ ...row, stripe_refund_status: outcome, attempt_id: "a3", client_id: "c2", amount_cents: 6_000, refund_amount_cents: 6_000 }];
        h.entries = asFailure;
        expect(await read(), `${stored} ${outcome}`).toMatchObject({ matched: 4, issues: [], notes: [] });
        h.entries = async (p: Parameters<typeof own>[0]) => {
          const page = await own(p);
          return { ...page, data: page.data.map((e) => (e.type === "refund" ? { ...e, source: { ...(e.source as object), status: outcome } } : e)) };
        };
        expect((await read()).notes, `${stored} ${outcome}`).toEqual([expect.objectContaining({ entryId: "txn_synth_e4", kind: "failed_later" })]);
      }
      for (const table of ["payment_charge_attempts", "payment_refunds"]) {
        expect(h.queries.filter((q) => q.table === table && q.filters.some((f) => f[0] === "in" && f[1] === "stripe_refund_id")).every((q) => q.select.includes("stripe_refund_status")), table).toBe(true);
      }
    });

    it("a refund that failed is still checked when Hone shows the payment as fully refunded", async () => {
      wholePayment({});
      const own = fakeDepositReads.balanceTransactions.list;
      h.entries = async (p: Parameters<typeof own>[0]) => {
        const page = await own(p);
        return { ...page, data: page.data.map((e) => (e.type === "refund" ? { ...e, type: "refund_failure", amount: 6_000, net: 6_000 } : e)) };
      };
      expect((await read()).issues.map((i) => [i.what, i.kind, i.honeState])).toEqual([["failed_refund", "status_differs", "payment_refunded"]]);
    });
  });

  it("shows no figures while Stripe is still working, or when it does not list the contents", async () => {
    for (const id of ["po_synth_waiting", "po_synth_manual"]) expect(await loadDeposit(OWNER, STUDIO, id)).toMatchObject({ ok: true, detail: null });
    expect(h.calls.some((c) => c.method === "balanceTransactions.list")).toBe(false);
  });

  it("says the check could not run when Hone's records cannot be read", async () => {
    for (const key of ["payment_charge_attempts.stripe_charge_id", "payment_refunds.stripe_refund_id", "payment_refund_reviews.stripe_refund_id", "payment_charge_attempts.id"]) {
      const kept = h.rows[key];
      h.rows[key] = "error";
      expect(await loadDeposit(OWNER, STUDIO, "po_synth_everyday"), key).toMatchObject({ ok: true, detail: { check: null, clientOf: {} } });
      h.rows[key] = kept;
    }
  });

  it("reads every page of entries, and shows nothing when there are too many", async () => {
    const one = FAKE_DEPOSIT_ENTRIES.po_synth_everyday![1]!;
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...one, id: `txn_${i}`, amount: 100, fee: 0, net: 100, fee_details: [] }));
    h.entries = paged(many(250));
    h.payouts.retrieve = () => ({ ...FAKE_DEPOSITS[1]!, amount: 25_000 });
    expect(await loadDeposit(OWNER, STUDIO, "po_synth_everyday")).toMatchObject({ ok: true, detail: { explanation: { unresolvedCents: 0, lines: { payments: { count: 250 } } } } });
    h.entries = paged(many(MAX_ENTRY_CALLS * 100 + 1));
    expect(await loadDeposit(OWNER, STUDIO, "po_synth_everyday")).toMatchObject({ ok: false, reason: "too_many_entries" });
  });

  it("an entry it cannot read, or a failed Stripe read, gives no figure and logs no detail", async () => {
    h.entries = () => ({ data: [{ ...FAKE_DEPOSIT_ENTRIES.po_synth_everyday![1]!, net: null }], has_more: false });
    expect(await loadDeposit(OWNER, STUDIO, "po_synth_everyday")).toEqual({ access: "granted", ok: false, reason: "read_failed" });
    h.entries = () => { throw Object.assign(new Error("secret detail"), { type: "StripeConnectionError" }); };
    expect(await loadDeposit(OWNER, STUDIO, "po_synth_everyday")).toEqual({ access: "granted", ok: false, reason: "read_failed" });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret detail");
  });

  it("another account's deposit, a wrong mode and a bad id are all not found", async () => {
    for (const id of ["po_other_studio", "ch_1", "po_1/x"]) expect(await loadDeposit(OWNER, STUDIO, id), id).toEqual({ access: "granted", ok: false, reason: "not_found" });
    h.livemode = true;
    expect(await loadDeposit(OWNER, STUDIO, "po_synth_everyday")).toEqual({ access: "granted", ok: false, reason: "not_found" });
  });
});

describe("the list", () => {
  it("pages through Stripe's list and counts what it could not read", async () => {
    const extra = Array.from({ length: 25 }, (_, i) => ({ ...FAKE_DEPOSITS[1]!, id: `po_x${i}`, currency: i === 3 ? "eur" : "cad" }));
    h.payouts.list = paged(extra);
    const first = await loadDeposits(OWNER, STUDIO, null);
    expect(first).toMatchObject({ ok: true, unreadable: 1, next: "po_x19", testMode: true });
    expect(await loadDeposits(OWNER, STUDIO, "po_x19")).toMatchObject({ ok: true, unreadable: 0, next: null });
  });

  it("says when Stripe is not connected or cannot be read", async () => {
    h.binding = { bound: false };
    expect(await loadDeposits(OWNER, STUDIO, null)).toEqual({ access: "granted", ok: false, reason: "not_connected" });
    h.binding = "read_failed";
    expect(await loadDeposits(OWNER, STUDIO, null)).toEqual({ access: "granted", ok: false, reason: "read_failed" });
  });
});

describe("deposits stay apart from income and from Hone's own billing", () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : []; });
  const imports = (f: string) => [...readFileSync(f, "utf8").matchAll(/from "([^"]+)"/g)].map((m) => m[1]!);
  const DEPOSIT = ["lib/billing/deposit.ts", "lib/billing/deposit-read.ts", "lib/billing/deposits-gate.ts", ...walk("app/(app)/financials/statement/deposits")];

  it("only the deposit screens and their links use a deposit figure", () => {
    const users = ["app", "lib", "components"].flatMap(walk).filter((f) => !DEPOSIT.includes(f) && imports(f).some((i) => /\/deposit(-read|s-gate|s-screen)?$/.test(i)));
    expect(users.sort()).toEqual(["app/(app)/financials/statement/page.tsx", "app/(app)/financials/statements/statements-chrome.tsx"]);
  });

  it("the deposit code reads Stripe, never writes, and never touches Hone subscriptions", () => {
    const calls = DEPOSIT.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\bstripe\.([a-zA-Z]+\.[a-zA-Z]+)\(/g)].map((m) => m[1]));
    expect(calls.sort()).toEqual(["balanceTransactions.list", "payouts.list", "payouts.retrieve"]);
    expect(DEPOSIT.flatMap(imports).filter((i) => /subscription|api\/billing/.test(i))).toEqual([]);
  });
});
