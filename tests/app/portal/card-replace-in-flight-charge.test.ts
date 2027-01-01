import { beforeEach, expect, it, vi } from "vitest";

// Sam, 16 Dec 2026 (#2301): replacing a card must not disrupt or redirect a
// pending or in-flight charge. A charge attempt pins its card when it is
// prepared, and a replacement retires that card row, so a replacement while an
// attempt is 'ready' or 'pending_stripe' would make the charge refuse on lineage.
const h = vi.hoisted(() => ({
  setupIntentCalls: 0,
  customerCalls: 0,
  attempts: [] as { id: string }[] | null,
  filters: [] as string[],
}));
vi.mock("@/lib/consent/current-card-authorization", () => ({
  getCardAuthorizationStatus: async () => ({ kind: "signed_current", signatureId: "sig-1" }),
}));
vi.mock("@/lib/portal/session", () => ({
  getCurrentPortalSession: async () => ({ studioId: "studio-1", clientId: "client-1" }),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/stripe/setup-intent", () => ({
  createCardOnFileSetupIntent: async () => {
    h.setupIntentCalls += 1;
    return { ok: true, clientSecret: "seti_secret", setupIntentId: "seti_1" };
  },
  getOrCreateStripeCustomerForCardOnFile: async () => {
    h.customerCalls += 1;
    return { ok: true, stripeCustomerId: "cus_test" };
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const rows: Record<string, unknown> = {
        clients: { id: "client-1", archived_at: null },
        studio_payment_settings: { stripe_account_id: "acct_test", stripe_account_status: "enabled", stripe_livemode: false },
      };
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (column: string, value: unknown) => { if (table === "payment_charge_attempts") h.filters.push(`${column}=${value}`); return q; };
      q.in = (column: string, values: unknown[]) => { h.filters.push(`${column} in ${values.join(",")}`); return q; };
      q.or = (filter: string) => { h.filters.push(`or ${filter}`); return q; };
      q.limit = () => q;
      q.maybeSingle = async () => ({ data: rows[table] ?? null, error: null });
      q.then = (resolve: (v: unknown) => unknown) => resolve(table === "payment_charge_attempts"
        ? h.attempts === null ? { data: null, error: { code: "57014" } } : { data: h.attempts, error: null }
        : { data: rows[table] ?? null, error: null });
      return q;
    },
  }),
}));
const { createCardSetupIntentAction } = await import("@/app/portal/payment-method-actions");
const { portalPageOwner } = await import("@/lib/portal/page-owner");
const OWNER = portalPageOwner({ studioId: "studio-1", clientId: "client-1" });

beforeEach(() => {
  h.setupIntentCalls = 0;
  h.customerCalls = 0;
  h.attempts = [];
  h.filters = [];
});

it("refuses to start a replacement while a charge on the current card is in flight", async () => {
  h.attempts = [{ id: "attempt-1" }];
  const result = await createCardSetupIntentAction(OWNER);
  expect(result).toEqual({ ok: false, error: expect.stringContaining("payment on your current card is still processing") });
  expect(h.setupIntentCalls).toBe(0);
  expect(h.customerCalls).toBe(0);
  expect(h.filters).toEqual(expect.arrayContaining([
    "studio_id=studio-1", "client_id=client-1", "stripe_livemode=false",
  ]));
  const or = h.filters.find((f) => f.startsWith("or "));
  expect(or).toMatch(/^or status\.eq\.pending_stripe,and\(status\.eq\.ready,created_at\.gt\.\d{4}-\d\d-\d\dT[\d:.]+Z\)$/);
  const cutoff = Date.parse(or!.match(/created_at\.gt\.(.*)\)$/)![1]);
  expect(Math.abs(Date.now() - 24 * 60 * 60 * 1000 - cutoff)).toBeLessThan(60_000);
});

it("fails closed when the in-flight check cannot be read", async () => {
  h.attempts = null;
  const result = await createCardSetupIntentAction(OWNER);
  expect(result.ok).toBe(false);
  expect(h.setupIntentCalls).toBe(0);
});

it("starts the replacement when no charge is in flight (control)", async () => {
  const result = await createCardSetupIntentAction(OWNER);
  expect(result.ok).toBe(true);
  expect(h.setupIntentCalls).toBe(1);
});
