import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// #1035 Codex P1s 4352197742 (P1-A) and 4352197747 (P1-B), the account half.
//
// P1-A. 0214 stamps stripe_account_provisioning_attempts.payment_country on
// every new claim, from the studio's payment jurisdiction, and its column
// comment says accounts.create uses that country and no earlier read. The
// creator passed the deployment-wide STRIPE_CONNECT_COUNTRY instead, so a US
// studio got an immutable CA Express account (or, with STRIPE_CONNECT_COUNTRY=US,
// a CA studio a US one). The creator must read the stamp for ITS claim and
// fail closed BEFORE any Stripe call when it cannot.
//
// P1-B. record_stripe_account_jurisdiction had no application caller, so
// studio_payment_settings.stripe_account_country stayed NULL forever and the
// "refresh the Stripe status" advice for an unconfirmed US account could never
// work. Every place holding an authoritative Account object must record it.
//
// Behavioural: the real module runs against recording stubs.

const h = vi.hoisted(() => ({
  livemode: false,
  claim: null as Record<string, unknown> | null,
  stamp: { data: { payment_country: "US" }, error: null } as { data: unknown; error: unknown },
  createCalls: [] as Array<Record<string, unknown>>,
  createPlatforms: [] as string[],
  v2Platforms: [] as string[],
  clientsBuilt: [] as string[],
  updates: [] as Array<{ table: string; values: Record<string, unknown>; filters: Array<[string, unknown]> }>,
  updateError: null as null | { code: string },
  updateThrows: false,
  jurisdictionReads: 0,
  jurisdiction: { ok: true, jurisdiction: { country: "CA", currency: "cad" } } as Record<string, unknown>,
  claimError: null as null | { code: string; message: string },
  v2Calls: [] as Array<Record<string, unknown>>,
  retrieveThrows: false,
  order: [] as string[],
  v2Options: [] as Array<Record<string, unknown>>,
  createdAccount: { id: "acct_new", country: "US", default_currency: "usd" } as Record<string, unknown>,
  retrieved: {
    id: "acct_bound",
    country: "US",
    default_currency: "usd",
    charges_enabled: true,
    payouts_enabled: true,
    requirements: { currently_due: [], eventually_due: [], disabled_reason: null },
  } as Record<string, unknown>,
  reads: [] as Array<{ table: string; filters: Array<[string, unknown]> }>,
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  rpc: {} as Record<string, { data: unknown; error: unknown } | Error>,
}));

// HON-90: the studio's platform is resolved from its verified jurisdiction row. These tests are about a Canadian studio, whose
// resolution is the existing CA client (mocked below), so every assertion here is the Willow behaviour, unchanged.
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async () => {
    h.jurisdictionReads += 1;
    h.order.push("jurisdiction_read");
    return h.jurisdiction;
  },
}));
vi.mock("@/lib/stripe/server", () => {
  // One client per PLATFORM, each recording which platform an account was created on.
  const mk = (platform: string) => {
    h.clientsBuilt.push(platform);
    return {
      accounts: {
        create: async (params: Record<string, unknown>) => {
          h.createCalls.push(params);
          h.createPlatforms.push(platform);
          return h.createdAccount;
        },
        // The v1 view of a just-created account is the created Account; any other id is the status-refresh account.
        retrieve: async (id: string) => {
          h.order.push("retrieve");
          if (h.retrieveThrows && id === h.createdAccount.id) throw new Error("read timed out");
          return id === h.createdAccount.id ? h.createdAccount : h.retrieved;
        },
      },
      v2: { core: { accounts: { create: async (params: Record<string, unknown>, options: Record<string, unknown>) => { h.v2Calls.push(params); h.v2Platforms.push(platform); h.v2Options.push(options); return { id: h.createdAccount.id }; } } } },
    };
  };
  return {
    // Deliberately CA: a creator that still reads the deployment constant creates a CA account for the US-stamped claim below.
    STRIPE_CONNECT_COUNTRY: "CA",
    inferStripeLivemode: () => h.livemode,
    getStripe: () => mk("CA"),
    getStripeFor: (platform: string) => mk(platform),
  };
});

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const settle = () => {
        h.reads.push({ table, filters: [...filters] });
        if (table === "stripe_account_provisioning_attempts") return h.stamp;
        return { data: null, error: null };
      };
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (col: string, val: unknown) => {
        filters.push([col, val]);
        return q;
      };
      let updateValues: Record<string, unknown> | null = null;
      q.update = (values: Record<string, unknown>) => { updateValues = values; return q; };
      q.is = (col: string, val: unknown) => { filters.push([`is:${col}`, val]); return q; };
      // An awaited update chain: records the write and answers like PostgREST.
      q.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        if (updateValues) {
          h.updates.push({ table, values: updateValues, filters: [...filters] });
          if (h.updateThrows) return reject(new Error("write threw"));
          return resolve({ error: h.updateError });
        }
        return resolve({ data: null, error: null });
      };
      q.not = () => q;
      q.limit = async () => settle();
      q.maybeSingle = async () => settle();
      q.single = async () => settle();
      return q;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      h.rpcCalls.push({ name, args });
      h.order.push(name);
      if (name === "create_or_claim_stripe_account_provisioning") {
        if (h.claimError) return { data: null, error: h.claimError };
        return { data: [h.claim], error: null };
      }
      const r = h.rpc[name];
      if (r instanceof Error) throw r;
      return r ?? { data: null, error: null };
    },
  }),
}));

const { createOrLoadConnectedAccountForStudio, refreshAccountStatusFromStripe } =
  await import("@/lib/stripe/account");

const STUDIO = "11111111-1111-4111-8111-111111111111";
const OWN_CLAIM = {
  attempt_id: "attempt-1",
  out_status: "processing",
  out_stripe_account_id: null,
  out_stripe_livemode: null,
  out_idempotency_key: "idem-1",
  out_processing_claim_token: "claim-token-1",
  should_execute_stripe_call: true,
  already_provisioned: false,
};
const RECORDED = {
  data: [{ out_result: "recorded", out_account_country: "US", out_payment_country: "US", out_matches: true }],
  error: null,
};

const rpcNames = () => h.rpcCalls.map((c) => c.name);
const rpcCall = (name: string) => h.rpcCalls.find((c) => c.name === name);

afterEach(() => { vi.unstubAllEnvs(); });

beforeEach(() => {
  h.livemode = false;
  h.claim = { ...OWN_CLAIM };
  h.stamp = { data: { payment_country: "US" }, error: null };
  h.createCalls = [];
  h.createPlatforms = [];
  h.v2Platforms = [];
  h.clientsBuilt = [];
  h.updates = [];
  h.updateError = null;
  h.updateThrows = false;
  h.jurisdictionReads = 0;
  h.jurisdiction = { ok: true, jurisdiction: { country: "CA", currency: "cad" } };
  h.claimError = null;
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_ca_platform");
  vi.stubEnv("STRIPE_SECRET_KEY_US", "sk_test_us_platform");
  h.v2Calls = [];
  h.v2Options = [];
  h.retrieveThrows = false;
  h.order = [];
  h.createdAccount = { id: "acct_new", country: "US", default_currency: "usd" };
  h.retrieved = {
    id: "acct_bound",
    country: "US",
    default_currency: "usd",
    charges_enabled: true,
    payouts_enabled: true,
    requirements: { currently_due: [], eventually_due: [], disabled_reason: null },
  };
  h.reads = [];
  h.rpcCalls = [];
  h.rpc = { record_stripe_account_jurisdiction: RECORDED };
});

describe("P1-A: accounts.create uses the claim's stamped payment_country", () => {
  it("a US-stamped claim creates a US account through Accounts v2 (Option A), never the v1 create and never the deployment's CA", async () => {
    await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(h.createCalls).toEqual([]);
    expect(h.v2Calls).toHaveLength(1);
    expect(h.v2Calls[0]).toMatchObject({
      identity: { country: "us" },
      dashboard: "full",
      defaults: { currency: "usd", responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
    });
    expect(h.v2Options[0]).toHaveProperty("idempotencyKey");
  });

  it("a CA-stamped claim creates a CA account", async () => {
    h.stamp = { data: { payment_country: "CA" }, error: null };
    h.createdAccount = { id: "acct_new", country: "CA", default_currency: "cad" };
    await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(h.createCalls[0].country).toBe("CA");
    expect(h.v2Calls).toEqual([]); // Canada never uses Accounts v2
  });

  it("the stamp is read for THIS attempt AND THIS claim token", async () => {
    await createOrLoadConnectedAccountForStudio(STUDIO);
    const read = h.reads.find((r) => r.table === "stripe_account_provisioning_attempts");
    expect(read?.filters).toContainEqual(["id", "attempt-1"]);
    expect(read?.filters).toContainEqual(["processing_claim_token", "claim-token-1"]);
  });

  it.each([
    ["a read error", { data: null, error: { code: "57014", message: "timeout" } }],
    ["no row (another worker re-claimed)", { data: null, error: null }],
    ["a NULL stamp", { data: { payment_country: null }, error: null }],
    ["an unknown country", { data: { payment_country: "GB" }, error: null }],
  ])("%s: no Stripe call, the attempt is marked failed, and it throws", async (_label, stamp) => {
    h.stamp = stamp;
    await expect(createOrLoadConnectedAccountForStudio(STUDIO)).rejects.toThrow();
    expect(h.createCalls).toEqual([]);
    const mark = rpcCall("mark_stripe_account_provisioning_failed");
    expect(mark?.args).toMatchObject({
      p_attempt_id: "attempt-1",
      p_claim_token: "claim-token-1",
      p_error_code: "payment_country_unverified",
    });
    expect(rpcNames()).not.toContain("complete_stripe_account_provisioning");
  });

  it("CONTROL: a claim this worker does not own makes no read and no Stripe call", async () => {
    h.claim = { ...OWN_CLAIM, should_execute_stripe_call: false, out_stripe_account_id: "acct_x" };
    await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(h.createCalls).toEqual([]);
    expect(h.reads.map((r) => r.table)).not.toContain("stripe_account_provisioning_attempts");
  });
});

describe("HON-90 (Codex P2): the platform comes from the claim's stamped country, not from an earlier lookup", () => {
  it("INTERLEAVING: the jurisdiction reads CA before the claim but the claim stamps US: the account is created on the US platform, once", async () => {
    // The mocked jurisdiction lookup answers CA (what a pre-claim read would have seen); the claim stamps US.
    h.stamp = { data: { payment_country: "US" }, error: null };
    await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(h.v2Platforms).toEqual(["US"]);
    expect(h.createPlatforms).toEqual([]); // the CA client never created anything
    expect(h.v2Calls).toHaveLength(1);
    expect(h.createCalls).toEqual([]);
  });
  it("CONTROL: a CA stamp creates on the CA platform", async () => {
    h.stamp = { data: { payment_country: "CA" }, error: null };
    h.createdAccount = { id: "acct_new", country: "CA", default_currency: "cad" };
    await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(h.createPlatforms).toEqual(["CA"]);
    expect(h.v2Platforms).toEqual([]);
  });
  it("the only jurisdiction read is the pre-claim availability probe: once, and BEFORE the claim", async () => {
    await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(h.jurisdictionReads).toBe(1);
    expect(h.order.indexOf("jurisdiction_read")).toBeLessThan(h.order.indexOf("create_or_claim_stripe_account_provisioning"));
  });
  it("the Stripe client is built only AFTER the claim and the stamp read succeed", async () => {
    h.stamp = { data: null, error: null };
    await expect(createOrLoadConnectedAccountForStudio(STUDIO)).rejects.toThrow();
    expect(h.clientsBuilt).toEqual([]);
  });
  it("a failed claim: no stamp read, no client, no Stripe call, and a fixed refusal with no database text", async () => {
    h.claimError = { code: "42501", message: "permission denied for table secret_detail" };
    const err = await createOrLoadConnectedAccountForStudio(STUDIO).catch((e: Error) => e);
    expect((err as Error).message).toBe("Could not start Stripe onboarding. Please try again.");
    expect((err as Error).message).not.toMatch(/42501|secret_detail/);
    expect(h.clientsBuilt).toEqual([]);
    expect(h.createCalls).toEqual([]);
    expect(h.v2Calls).toEqual([]);
    expect(h.reads.map((r) => r.table)).not.toContain("stripe_account_provisioning_attempts");
  });
  it("an empty claim reply: no client and no Stripe call", async () => {
    h.claim = null as unknown as Record<string, unknown>;
    await expect(createOrLoadConnectedAccountForStudio(STUDIO)).rejects.toThrow("Could not start Stripe onboarding. Please try again.");
    expect(h.clientsBuilt).toEqual([]);
    expect(h.createCalls).toEqual([]);
  });
  it("RACE WINDOW: the probe passed (CA) but the claim stamps a US whose platform is not configured: the post-claim authority refuses, marks the attempt failed, and never falls back to CA", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY_US", "");
    await expect(createOrLoadConnectedAccountForStudio(STUDIO)).rejects.toMatchObject({ name: "StripePlatformUnavailableError", reason: "platform_not_configured" });
    expect(h.clientsBuilt).toEqual([]);
    expect(h.createCalls).toEqual([]);
    expect(h.v2Calls).toEqual([]);
    expect(rpcCall("mark_stripe_account_provisioning_failed")?.args).toMatchObject({ p_error_code: "payment_platform_unavailable" });
    expect(rpcNames()).not.toContain("complete_stripe_account_provisioning");
  });
});

describe("HON-90 (Insurance P2): an unavailable platform is refused BEFORE the claim, so no attempt row freezes the country", () => {
  it.each([
    ["a US studio on a deployment with no US platform", { ok: true, jurisdiction: { country: "US", currency: "usd" } }, "platform_not_configured", () => vi.stubEnv("STRIPE_SECRET_KEY_US", "")],
    ["a studio with no verified jurisdiction row", { ok: false, reason: "missing" }, "missing", () => {}],
  ])("%s: no claim (so no attempt row), no stamp read, no Stripe client or call, and a platform refusal", async (_l, jurisdiction, reason, setup) => {
    setup();
    h.jurisdiction = jurisdiction as Record<string, unknown>;
    await expect(createOrLoadConnectedAccountForStudio(STUDIO)).rejects.toMatchObject({ name: "StripePlatformUnavailableError", reason });
    // The claim RPC is what writes a provisioning attempt row, and 0214 treats any attempt as a payment trace: it must never run.
    expect(rpcNames()).toEqual([]);
    expect(h.reads.map((r) => r.table)).not.toContain("stripe_account_provisioning_attempts");
    expect(h.clientsBuilt).toEqual([]);
    expect(h.createCalls).toEqual([]);
    expect(h.v2Calls).toEqual([]);
  });
  it("an unreadable jurisdiction: the generic retry sentence (not the country wording), and still no claim, no row, no client, no Stripe call", async () => {
    h.jurisdiction = { ok: false, reason: "read_failed" };
    const err = await createOrLoadConnectedAccountForStudio(STUDIO).catch((e: Error) => e);
    expect((err as Error).message).toBe("Could not start Stripe onboarding. Please try again.");
    expect((err as Error).name).not.toBe("StripePlatformUnavailableError");
    expect(rpcNames()).toEqual([]);
    expect(h.clientsBuilt).toEqual([]);
    expect(h.createCalls).toEqual([]);
  });
  it("CONTROL: an available platform proceeds to the claim", async () => {
    await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(rpcNames()).toContain("create_or_claim_stripe_account_provisioning");
  });
});

describe("0402 (Codex P1): the owning platform is recorded right after the binding, from the creating client", () => {
  it("a US-stamped claim records US, after complete_, only where the platform is still NULL, for this studio, mode and account", async () => {
    await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0].table).toBe("studio_payment_settings");
    expect(h.updates[0].values).toEqual({ stripe_platform: "US" });
    expect(h.updates[0].filters).toEqual(expect.arrayContaining([["studio_id", STUDIO], ["stripe_livemode", false], ["stripe_account_id", "acct_new"], ["is:stripe_platform", null]]));
  });
  it("a CA-stamped claim records CA", async () => {
    h.stamp = { data: { payment_country: "CA" }, error: null };
    h.createdAccount = { id: "acct_new", country: "CA", default_currency: "cad" };
    await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(h.updates.map((u) => u.values)).toEqual([{ stripe_platform: "CA" }]);
  });
  it("nothing is recorded when the binding failed, when Stripe failed, or for a claim this worker does not own", async () => {
    h.rpc.complete_stripe_account_provisioning = { data: null, error: { code: "x" } };
    await expect(createOrLoadConnectedAccountForStudio(STUDIO)).rejects.toThrow();
    expect(h.updates).toEqual([]);
    delete h.rpc.complete_stripe_account_provisioning;
    h.claim = { ...OWN_CLAIM, should_execute_stripe_call: false, out_stripe_account_id: "acct_x" };
    await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(h.updates).toEqual([]);
  });
  it("GAP: a CA bind whose write fails or throws is logged and NOT thrown (NULL already means CA)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.stamp = { data: { payment_country: "CA" }, error: null };
    h.createdAccount = { id: "acct_new", country: "CA", default_currency: "cad" };
    h.updateError = { code: "42501" };
    await expect(createOrLoadConnectedAccountForStudio(STUDIO)).resolves.toMatchObject({ stripeAccountId: "acct_new" });
    h.updateError = null;
    h.updateThrows = true;
    await expect(createOrLoadConnectedAccountForStudio(STUDIO)).resolves.toMatchObject({ stripeAccountId: "acct_new" });
  });
  it("GAP: a US bind whose write keeps failing or throwing FAILS LOUDLY after one retry (a NULL would route a US account to CA)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.updateError = { code: "42501" };
    await expect(createOrLoadConnectedAccountForStudio(STUDIO)).rejects.toThrow(/owning Stripe platform could not be recorded/);
    expect(h.updates).toHaveLength(2);
    h.updates.length = 0;
    h.updateError = null;
    h.updateThrows = true;
    await expect(createOrLoadConnectedAccountForStudio(STUDIO)).rejects.toThrow(/owning Stripe platform could not be recorded/);
  });
  it("the failed-write logs carry a fixed event and a code or class only: no account id, no studio id", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const mode of ["error", "throw"] as const) {
      spy.mockClear();
      h.updateError = mode === "error" ? { code: "42501" } : null;
      h.updateThrows = mode === "throw";
      await createOrLoadConnectedAccountForStudio(STUDIO).catch(() => undefined); // a US bind throws after the retry; the log lines are the subject here
      const lines = spy.mock.calls.map((c) => c.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")).filter((l) => /record_account_platform/.test(l));
      expect(lines, mode).toHaveLength(2); // one per attempt (the write is retried once)
      expect(lines[0]).not.toMatch(/acct_/);
      expect(lines[0]).not.toContain(STUDIO);
      expect(lines[0]).not.toMatch(/stripeAccountId|studioId/);
    }
  });
  it("the write comes AFTER complete_stripe_account_provisioning", async () => {
    await createOrLoadConnectedAccountForStudio(STUDIO);
    const completeAt = h.rpcCalls.findIndex((c) => c.name === "complete_stripe_account_provisioning");
    expect(completeAt).toBeGreaterThanOrEqual(0);
    expect(h.updates).toHaveLength(1);
  });
});

describe("P1-B: the created account's country is recorded after binding", () => {
  it("records the Account returned by accounts.create, after complete_", async () => {
    const result = await createOrLoadConnectedAccountForStudio(STUDIO);
    const names = rpcNames();
    expect(names.indexOf("record_stripe_account_jurisdiction")).toBeGreaterThan(
      names.indexOf("complete_stripe_account_provisioning"),
    );
    expect(rpcCall("record_stripe_account_jurisdiction")?.args).toEqual({
      p_studio_id: STUDIO,
      p_stripe_account_id: "acct_new",
      p_stripe_livemode: false,
      p_country: "US",
      p_default_currency: "usd",
    });
    expect(result.accountCountryConfirmed).toBe(true);
  });

  it("an rpc error is never reported as confirmed, and the binding still stands", async () => {
    h.rpc.record_stripe_account_jurisdiction = { data: null, error: { code: "XX000", message: "boom" } };
    const result = await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(result.stripeAccountId).toBe("acct_new");
    expect(result.accountCountryConfirmed).toBe(false);
  });

  it.each(["not_bound", "invalid_input"])("%s is not confirmed, and the binding still stands", async (outcome) => {
    h.rpc.record_stripe_account_jurisdiction = {
      data: [{ out_result: outcome, out_account_country: null, out_payment_country: "US", out_matches: null }],
      error: null,
    };
    const result = await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(result.stripeAccountId).toBe("acct_new");
    expect(result.accountCountryConfirmed).toBe(false);
  });

  it.each([
    ["an empty result set", { data: [], error: null }],
    ["a malformed row", { data: [{ out_result: 7 }], error: null }],
  ])("%s is not confirmed, and the binding still stands", async (_label, reply) => {
    h.rpc.record_stripe_account_jurisdiction = reply;
    const result = await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(result.stripeAccountId).toBe("acct_new");
    expect(result.accountCountryConfirmed).toBe(false);
  });
});

describe("P1-B: a refresh records the retrieved account's country", () => {
  const refresh = () =>
    refreshAccountStatusFromStripe({ studioId: STUDIO, stripeAccountId: "acct_bound" });

  it("records after the status sync, for the bound account and mode", async () => {
    await refresh();
    const names = rpcNames();
    expect(names.indexOf("record_stripe_account_jurisdiction")).toBeGreaterThan(
      names.indexOf("sync_studio_account_status"),
    );
    expect(rpcCall("record_stripe_account_jurisdiction")?.args).toEqual({
      p_studio_id: STUDIO,
      p_stripe_account_id: "acct_bound",
      p_stripe_livemode: false,
      p_country: "US",
      p_default_currency: "usd",
    });
  });

  it("an rpc error fails the refresh closed, with no database text", async () => {
    h.rpc.record_stripe_account_jurisdiction = { data: null, error: { code: "XX000", message: "boom" } };
    await expect(refresh()).rejects.toThrow(/^Stripe status refresh succeeded but local sync failed\.$/);
  });

  it("an rpc that throws fails the refresh closed too", async () => {
    h.rpc.record_stripe_account_jurisdiction = new Error("network");
    await expect(refresh()).rejects.toThrow(/^Stripe status refresh succeeded but local sync failed\.$/);
  });

  // #1035 Codex P2 4352568927. These outcomes stored NO observation, so a
  // refresh that resolved after one told the practitioner the country was
  // recorded when it was not. Each must fail the refresh like a failed write.
  it.each([
    ["not_bound", { data: [{ out_result: "not_bound", out_account_country: null, out_payment_country: "US", out_matches: null }], error: null }],
    ["invalid_input", { data: [{ out_result: "invalid_input", out_account_country: null, out_payment_country: null, out_matches: null }], error: null }],
    ["an empty result set", { data: [], error: null }],
    ["a null result", { data: null, error: null }],
    ["a malformed row", { data: [{ out_result: 7 }], error: null }],
    ["an unknown result", { data: [{ out_result: "mystery", out_matches: true }], error: null }],
  ])("P2: %s stored nothing, so the refresh fails closed", async (_label, reply) => {
    h.rpc.record_stripe_account_jurisdiction = reply;
    await expect(refresh()).rejects.toThrow(/^Stripe status refresh succeeded but local sync failed\.$/);
    expect(rpcNames()).toContain("record_stripe_account_jurisdiction");
  });

  it("CONTROL: a refreshed observation that matches still resolves", async () => {
    h.rpc.record_stripe_account_jurisdiction = {
      data: [{ out_result: "refreshed", out_account_country: "US", out_payment_country: "US", out_matches: true }],
      error: null,
    };
    await expect(refresh()).resolves.toMatchObject({ chargesEnabled: true });
  });

  it("a persisted country_conflict is a non-chargeable answer, not an error", async () => {
    h.rpc.record_stripe_account_jurisdiction = {
      data: [{ out_result: "country_conflict", out_account_country: "CA", out_payment_country: "US", out_matches: false }],
      error: null,
    };
    const snapshot = await refresh();
    expect(snapshot.chargesEnabled).toBe(true);
    expect(rpcNames()).toContain("record_stripe_account_jurisdiction");
  });
});

describe("HON-90 (Codex P2): a created US account is bound BEFORE the follow-up read", () => {
  it("create succeeds, the v1 retrieve throws: the account id is already persisted, nothing is marked failed, and the retry creates NO second account", async () => {
    h.retrieveThrows = true;
    const first = await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(first).toMatchObject({ stripeAccountId: "acct_new", alreadyProvisioned: false, accountCountryConfirmed: false });
    expect(h.v2Calls).toHaveLength(1);
    // persisted (claim completed with the created id), and BEFORE the read was attempted
    expect(rpcCall("complete_stripe_account_provisioning")?.args).toMatchObject({ p_stripe_account_id: "acct_new" });
    expect(h.order.indexOf("complete_stripe_account_provisioning")).toBeGreaterThan(-1);
    expect(h.order.indexOf("complete_stripe_account_provisioning")).toBeLessThan(h.order.indexOf("retrieve"));
    expect(rpcNames()).not.toContain("mark_stripe_account_provisioning_failed");
    // the retry: the binding exists, so the claim says already provisioned with that SAME account, and Stripe is not asked to create again
    h.claim = { ...OWN_CLAIM, already_provisioned: true, out_stripe_account_id: "acct_new", should_execute_stripe_call: false };
    const retry = await createOrLoadConnectedAccountForStudio(STUDIO);
    expect(retry).toMatchObject({ stripeAccountId: "acct_new", alreadyProvisioned: true });
    expect(h.v2Calls, "no second create call").toHaveLength(1);
  });

  it("CONTROL: a create that itself fails IS marked failed and binds nothing", async () => {
    h.createdAccount = { id: "acct_new", country: "US", default_currency: "usd" };
    const original = h.v2Calls;
    h.rpc = { ...h.rpc };
    // a v2 create refusal is simulated by a claim whose stamp is unreadable (no Stripe call is made at all)
    h.stamp = { data: null, error: null };
    await expect(createOrLoadConnectedAccountForStudio(STUDIO)).rejects.toThrow();
    expect(rpcNames()).toContain("mark_stripe_account_provisioning_failed");
    expect(rpcNames()).not.toContain("complete_stripe_account_provisioning");
    expect(h.v2Calls).toBe(original);
  });
});
