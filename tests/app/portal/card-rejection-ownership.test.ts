import { beforeEach, describe, expect, it, vi } from "vitest";
type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
function builder(table: string) {
  const preds: Array<(r: Row) => boolean> = [];
  let capped: number | null = null;
  const chain = {
    select() {
      return chain;
    },
    eq(col: string, value: unknown) {
      const arrow = col.match(/^(\w+)->>(\w+)$/);
      if (arrow) {
        const [, jsonCol, key] = arrow;
        preds.push((r) => {
          const doc = (r[jsonCol] ?? {}) as Record<string, unknown>;
          const v = doc[key];
          return v !== undefined && v !== null && String(v) === String(value);
        });
        return chain;
      }
      preds.push((r) => r[col] === value);
      return chain;
    },
    not(col: string, op: string, value: unknown) {
      if (op !== "is" || value !== null) {
        throw new Error(`fake supabase: unsupported not(${col}, ${op})`);
      }
      preds.push((r) => (r[col] ?? null) !== null);
      return chain;
    },
    limit(n: number) {
      capped = n;
      return chain;
    },
    rows() {
      let out = (tables[table] ?? []).filter((r) => preds.every((p) => p(r)));
      if (capped != null) out = out.slice(0, capped);
      return out;
    },
    maybeSingle() {
      const out = chain.rows();
      return Promise.resolve({ data: out[0] ?? null, error: null });
    },
    then(resolve: (v: { data: Row[]; error: null }) => unknown) {
      return Promise.resolve({ data: chain.rows(), error: null }).then(
        resolve as never,
      );
    },
  };
  return chain;
}
const fakeAdmin = {
  from(table: string) {
    return builder(table);
  },
};
const { createAdminClient, getCurrentPortalSession } = vi.hoisted(() => ({
  createAdminClient: vi.fn(),
  getCurrentPortalSession: vi.fn(),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient }));
vi.mock("@/lib/portal/session", () => ({ getCurrentPortalSession }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: vi.fn() }));
vi.mock("@/lib/stripe/setup-intent", () => ({
  createCardOnFileSetupIntent: vi.fn(),
  getOrCreateStripeCustomerForCardOnFile: vi.fn(),
}));
vi.mock("@/lib/consent/current-card-authorization", () => ({
  getCardAuthorizationStatus: vi.fn(),
}));
import { confirmCardPersistedAction } from "@/app/portal/payment-method-actions";
import { portalPageOwner } from "@/lib/portal/page-owner";
const STUDIO = "studio-1";
const CLIENT_A = "client-a";
const CLIENT_B = "client-b";
const ACCOUNT = "acct_test_1";
const CUSTOMER_A = "cus_a";
const LIVEMODE = false;
const SETI = "seti_shared_1";
function signInAs(clientId: string, studioId: string = STUDIO) {
  getCurrentPortalSession.mockResolvedValue({ studioId, clientId });
}
function seedRejection(opts: {
  setupIntentId?: string;
  customerId?: string | null;
  accountId?: string | null;
  livemode?: boolean | null;
  processed?: boolean;
} = {}) {
  const {
    setupIntentId = SETI,
    customerId = CUSTOMER_A,
    accountId = ACCOUNT,
    livemode = LIVEMODE,
    processed = true,
  } = opts;
  const summary: Record<string, unknown> = {
    eventType: "setup_intent.succeeded",
    setupIntentId,
    terminalRejection: true,
    opsAlertAttempted: true,
  };
  if (customerId !== null) summary.stripeCustomerId = customerId;
  if (accountId !== null) summary.stripeAccountId = accountId;
  if (livemode !== null) summary.stripeLivemode = livemode;
  tables.stripe_events.push({
    id: `evt-${tables.stripe_events.length + 1}`,
    event_type: "setup_intent.succeeded",
    processed_at: processed ? "2026-08-12T00:00:00Z" : null,
    payload_summary: summary,
  });
}
function seedCustomerOwnership(clientId: string, customerId = CUSTOMER_A) {
  tables.client_stripe_customers.push({
    studio_id: STUDIO,
    client_id: clientId,
    stripe_account_id: ACCOUNT,
    stripe_livemode: LIVEMODE,
    stripe_customer_id: customerId,
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  tables.client_payment_methods = [];
  tables.stripe_events = [];
  tables.client_stripe_customers = [];
  createAdminClient.mockReturnValue(fakeAdmin);
  signInAs(CLIENT_A);
});
async function confirm(setupIntentId = SETI) {
  const session = await getCurrentPortalSession();
  return confirmCardPersistedAction(setupIntentId, session ? portalPageOwner(session) : "none");
}
describe("CASE A — the rightful client sees their own terminal rejection", () => {
  it("returns rejected when the customer on the event resolves to this client", async () => {
    seedRejection();
    seedCustomerOwnership(CLIENT_A);
    await expect(confirm()).resolves.toEqual({ ok: true, state: "rejected" });
  });
  it("carries no internal reason to the browser", async () => {
    seedRejection();
    seedCustomerOwnership(CLIENT_A);
    const res = await confirm();
    expect(Object.keys(res).sort()).toEqual(["ok", "state"]);
    expect(JSON.stringify(res)).not.toMatch(/mismatch|lineage|metadata|reason/i);
  });
});
describe("CASE B — a SAME-STUDIO different client cannot observe it", () => {
  it("client B holding the exact SetupIntent id gets pending, not rejected", async () => {
    seedRejection();
    seedCustomerOwnership(CLIENT_A);
    signInAs(CLIENT_A);
    expect(await confirm()).toEqual({ ok: true, state: "rejected" });
    signInAs(CLIENT_B);
    expect(await confirm()).toEqual({ ok: true, state: "pending" });
  });
  it("B's answer is indistinguishable from a SetupIntent that does not exist", async () => {
    seedRejection();
    seedCustomerOwnership(CLIENT_A);
    signInAs(CLIENT_B);
    const known = await confirm(SETI);
    const unknown = await confirm("seti_never_seen");
    expect(known).toEqual(unknown);
  });
  it("holds even when B owns a DIFFERENT customer in the same studio", async () => {
    seedRejection();
    seedCustomerOwnership(CLIENT_A, CUSTOMER_A);
    seedCustomerOwnership(CLIENT_B, "cus_b");
    signInAs(CLIENT_B);
    expect(await confirm()).toEqual({ ok: true, state: "pending" });
  });
});
describe("CASE C — an unbindable rejection never reads as rejected", () => {
  it("no customer on the event → pending", async () => {
    seedRejection({ customerId: null });
    seedCustomerOwnership(CLIENT_A);
    expect(await confirm()).toEqual({ ok: true, state: "pending" });
  });
  it("no account on the event → pending", async () => {
    seedRejection({ accountId: null });
    seedCustomerOwnership(CLIENT_A);
    expect(await confirm()).toEqual({ ok: true, state: "pending" });
  });
  it("no livemode on the event → pending", async () => {
    seedRejection({ livemode: null });
    seedCustomerOwnership(CLIENT_A);
    expect(await confirm()).toEqual({ ok: true, state: "pending" });
  });
  it("customer present but Hone has no provisioning row → pending", async () => {
    seedRejection();
    expect(await confirm()).toEqual({ ok: true, state: "pending" });
  });
  it("a rejection in the OTHER Stripe mode does not bind", async () => {
    seedRejection({ livemode: !LIVEMODE });
    seedCustomerOwnership(CLIENT_A);
    expect(await confirm()).toEqual({ ok: true, state: "pending" });
  });
  it("a rejection on a DIFFERENT connected account does not bind", async () => {
    seedRejection({ accountId: "acct_other" });
    seedCustomerOwnership(CLIENT_A);
    expect(await confirm()).toEqual({ ok: true, state: "pending" });
  });
});
describe("the durable event is the authority", () => {
  it("an UNPROCESSED rejection is not yet terminal", async () => {
    seedRejection({ processed: false });
    seedCustomerOwnership(CLIENT_A);
    expect(await confirm()).toEqual({ ok: true, state: "pending" });
  });
  it("an active Hone card wins over everything — saved", async () => {
    tables.client_payment_methods.push({
      id: "cpm-1",
      studio_id: STUDIO,
      client_id: CLIENT_A,
      stripe_setup_intent_id: SETI,
      status: "active",
      brand: "visa",
      last4: "4242",
    });
    seedRejection();
    seedCustomerOwnership(CLIENT_A);
    const res = await confirm();
    expect((res as { state: string }).state).toBe("saved");
  });
  it("another client's ACTIVE card is not this caller's saved state", async () => {
    tables.client_payment_methods.push({
      id: "cpm-b",
      studio_id: STUDIO,
      client_id: CLIENT_B,
      stripe_setup_intent_id: SETI,
      status: "active",
      brand: "visa",
      last4: "4242",
    });
    signInAs(CLIENT_A);
    expect(await confirm()).toEqual({ ok: true, state: "pending" });
  });
});
describe("session and input handling", () => {
  it("no portal session → refusal, never a state read", async () => {
    getCurrentPortalSession.mockResolvedValue(null);
    const res = await confirm();
    expect((res as { ok: boolean }).ok).toBe(false);
    expect(createAdminClient).not.toHaveBeenCalled();
  });
  it("a non-SetupIntent id is refused before any query", async () => {
    const res = await confirm("cus_not_a_setup_intent");
    expect((res as { ok: boolean }).ok).toBe(false);
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});
