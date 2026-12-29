import { replayPair } from "../../helpers/replay";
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
const intents = new Map<string, string>();
let loseResponse = false;
vi.mock("@/lib/stripe/studio-platform", () => ({
  requireStripeForStudio: async () => ({ setupIntents: {
    create: async (params: { customer: string }, options: { stripeAccount: string; idempotencyKey: string }) => {
      expect(params.customer).toBe("cus_test");
      expect(options.stripeAccount).toBe("acct_test");
      h.setupIntentCalls++;
      const key = options.idempotencyKey;
      expect(key).toBeTruthy();
      if (!intents.has(key)) intents.set(key, "seti_" + (intents.size + 1));
      if (loseResponse) throw new Error("Response lost after create");
      return { id: intents.get(key), client_secret: "test-secret" };
    },
  } }),
}));
vi.mock("@/lib/stripe/setup-intent", async actual => ({
  ...await actual<typeof import("@/lib/stripe/setup-intent")>(),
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

beforeEach(() => {
  intents.clear();
  loseResponse = false;
  h.setupIntentCalls = 0;
  h.customerCalls = 0;
  h.attempts = [];
  h.filters = [];
});

it("refuses to start a replacement while a charge on the current card is in flight", async () => {
  h.attempts = [{ id: "attempt-1" }];
  const result = await createCardSetupIntentAction(nonce);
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
  const result = await createCardSetupIntentAction(nonce);
  expect(result.ok).toBe(false);
  expect(h.setupIntentCalls).toBe(0);
});

it("starts the replacement when no charge is in flight (control)", async () => {
  const result = await createCardSetupIntentAction(nonce);
  expect(result.ok).toBe(true);
  expect(h.setupIntentCalls).toBe(1);
});

const nonce = "11111111-1111-4111-8111-111111111111";
const another = "22222222-2222-4222-8222-222222222222";

it("[seed 6361] a timeout after SetupIntent creation and an hour-late retry reuse one attempt", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 1) + 6361 });
  try {
    loseResponse = true;
    expect(await createCardSetupIntentAction(nonce)).toMatchObject({ ok: false });
    expect(intents.size).toBe(1);
    loseResponse = false;
    vi.setSystemTime(Date.now() + 3_600_000);
    const results = await replayPair(() => createCardSetupIntentAction(nonce));
    expect(intents.size).toBe(1);
    expect(results).toMatchObject(Array(2).fill({ ok: true, setupIntentId: "seti_1" }));
  } finally {
    vi.useRealTimers();
  }
});

it("[seed 6362] two different changes to the card in the same minute get separate forms", async () => {
  const keys = [nonce, another];
  const result = await replayPair(() => createCardSetupIntentAction(keys.shift()!));
  expect(intents.size).toBe(2);
  expect(result).toContainEqual(expect.objectContaining({ ok: true, setupIntentId: "seti_1" }));
  expect(result).toContainEqual(expect.objectContaining({ ok: true, setupIntentId: "seti_2" }));
});

it("[seed 6363] an older card form cannot issue an untracked setup request", async () => {
  for (const id of [undefined, "", "invalid"]) {
    expect(await createCardSetupIntentAction(id)).toMatchObject({ ok: false, error: expect.stringMatching(/Refresh/) });
  }
  expect(h.customerCalls).toBe(0);
  expect(h.setupIntentCalls).toBe(0);
});
