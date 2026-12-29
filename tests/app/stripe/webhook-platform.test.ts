import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pairBarrier, replayPair } from "@/tests/helpers/replay";
vi.mock("server-only", () => ({}));
const CA_SECRET = "whsec_" + "ca".repeat(16);
const US_SECRET = "whsec_" + "us".repeat(16);
const bodyFor = (account: string, livemode: boolean) => JSON.stringify({ id: "evt_1", object: "event", type: "customer.created", livemode, account, data: { object: {} } });
let BODY = bodyFor("acct_bound", false);
const built = vi.hoisted(() => ({ keys: [] as string[] }));
vi.mock("@/lib/stripe/server", async () => {
  const { default: Stripe } = await import("stripe");
  const make = (key: string) => {
    built.keys.push(key);
    const stripe = new Stripe(key);
    return {
      webhooks: stripe.webhooks,
      accounts: { retrieve: async (id: string) => ({ id, country: key.startsWith("sk_test_us") ? "US" : "CA", charges_enabled: true }) },
    };
  };
  return { getStripe: () => make("sk_test_" + "ca".repeat(20)), getStripeFor: (p: string) => make(`sk_test_${p === "US" ? "us" : "ca"}`.padEnd(48, "x")) };
});
const claims = vi.hoisted(() => ({
  n: 0,
  events: new Map<string, "processing" | "processed">(),
  syncs: [] as string[],
  marks: [] as string[],
  beforeClaim: undefined as (() => Promise<void>) | undefined,
}));
const bind = vi.hoisted(() => ({
  studioId: null as string | null,
  platform: null as unknown,
  extra: [] as Array<{ studio_id: string; stripe_livemode: boolean | null; stripe_account_id: string | null; stripe_platform?: unknown }>,
  jurisdiction: { ok: true, jurisdiction: { country: "US", currency: "usd" } } as { ok: boolean; jurisdiction?: { country: string; currency: string }; reason?: string },
}));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => bind.jurisdiction }));
vi.mock("@/lib/supabase/admin-server", async () => {
  const { fakeSettingsAdmin, newFakeSettings } = await import("../../lib/stripe/helpers/fake-settings-admin");
  return {
    createAdminClient: () => ({
      from: (t: string) => {
        const st = newFakeSettings();
        st.rows = [...(bind.studioId ? [{ studio_id: bind.studioId, stripe_account_id: "acct_bound", stripe_livemode: false, stripe_platform: bind.platform }] : []), ...bind.extra];
        return fakeSettingsAdmin(st).from(t);
      },
      rpc: async (name: string, args: Record<string, unknown>) => {
        if (name === "claim_stripe_event") {
          claims.n += 1;
          await claims.beforeClaim?.();
          const key = JSON.stringify([args.p_stripe_account_id, args.p_stripe_livemode, args.p_event_id]);
          if (claims.events.get(key) === "processed") return { data: [{ already_processed: true }], error: null };
          if (claims.events.has(key)) return { data: [{ currently_processing_elsewhere: true }], error: null };
          claims.events.set(key, "processing");
          return { data: [{ claimed_by_this_request: true, claim_token: key }], error: null };
        }
        if (name === "sync_studio_account_status") claims.syncs.push(String(args.p_studio_id));
        if (name === "record_stripe_account_jurisdiction") {
          return { data: [{ out_result: "recorded", out_matches: true }], error: null };
        }
        if (name === "mark_stripe_event_processed") {
          claims.marks.push(String(args.p_event_id));
          claims.events.set(String(args.p_claim_token), "processed");
        }
        return { data: null, error: null };
      },
    }),
  };
});
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: async () => undefined }));
async function sign(secret: string) {
  const { default: Stripe } = await import("stripe");
  return Stripe.webhooks.generateTestHeaderString({ payload: BODY, secret });
}
const req = (sig: string) => new Request("http://x.test/hook", { method: "POST", body: BODY, headers: { "stripe-signature": sig } });
const KEYS = ["STRIPE_WEBHOOK_SECRET", "STRIPE_WEBHOOK_SECRET_US"];
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.STRIPE_WEBHOOK_SECRET = CA_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET_US = US_SECRET;
  claims.n = 0;
  claims.events.clear();
  claims.syncs.length = 0;
  claims.marks.length = 0;
  claims.beforeClaim = undefined;
  bind.studioId = null;
  bind.jurisdiction = { ok: true, jurisdiction: { country: "US", currency: "usd" } };
  bind.platform = null;
  bind.extra = [];
  BODY = bodyFor("acct_bound", false);
  built.keys.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.restoreAllMocks();
});
describe("the two webhook routes verify with their own platform's secret", () => {
  it("the CA route accepts a CA-signed event and refuses a US-signed one", async () => {
    const { POST } = await import("@/app/api/stripe/webhook/route");
    expect((await POST(req(await sign(US_SECRET)))).status).toBe(400);
    expect(claims.n).toBe(0);
    expect((await POST(req(await sign(CA_SECRET)))).status).toBe(200);
    expect(claims.n).toBe(1);
  });
  it("the US route accepts a US-signed event and refuses a CA-signed one", async () => {
    const { POST } = await import("@/app/api/stripe/webhook-us/route");
    expect((await POST(req(await sign(CA_SECRET)))).status).toBe(400);
    expect(claims.n).toBe(0);
    expect((await POST(req(await sign(US_SECRET)))).status).toBe(200);
    expect(claims.n).toBe(1);
  });
  it("the US route with no US secret configured refuses everything, and never falls back to the CA secret", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET_US;
    const { POST } = await import("@/app/api/stripe/webhook-us/route");
    expect((await POST(req(await sign(CA_SECRET)))).status).toBe(400);
    expect(claims.n).toBe(0);
  });
  it("IDENTICAL secrets: the US route refuses (route separation depends on the secrets differing); the CA route is unchanged", async () => {
    process.env.STRIPE_WEBHOOK_SECRET_US = CA_SECRET;
    const us = await import("@/app/api/stripe/webhook-us/route");
    const ca = await import("@/app/api/stripe/webhook/route");
    expect((await us.POST(req(await sign(CA_SECRET)))).status).toBe(400);
    expect(claims.n).toBe(0);
    expect((await ca.POST(req(await sign(CA_SECRET)))).status).toBe(200);
    expect(claims.n).toBe(1);
  });
  it("CONTROL: with different secrets the US route accepts its own signature (the refusal above is the equality rule, not a broken fixture)", async () => {
    const us = await import("@/app/api/stripe/webhook-us/route");
    expect((await us.POST(req(await sign(US_SECRET)))).status).toBe(200);
  });
  it.each(["CA", "US"])("%s processes a same-millisecond account update once and acknowledges a later replay", async (platform) => {
    const { POST } = platform === "US"
      ? await import("@/app/api/stripe/webhook-us/route")
      : await import("@/app/api/stripe/webhook/route");
    bind.studioId = "studio-1";
    bind.platform = platform;
    BODY = JSON.stringify({
      id: "evt_1", object: "event", type: "account.updated", account: "acct_bound", livemode: false,
      data: { object: { id: "acct_bound", object: "account", country: platform, charges_enabled: true } },
    });
    const sig = await sign(platform === "US" ? US_SECRET : CA_SECRET);
    claims.beforeClaim = pairBarrier();
    const responses = await replayPair(() => POST(req(sig)));
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(claims.n).toBe(2);
    const retry = await POST(req(sig));
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ alreadyProcessed: true });
    expect(claims.syncs).toEqual(["studio-1"]);
    expect(claims.marks).toEqual(["evt_1"]);
  });
  it("the platform is fixed by the route: a CA delivery after a US one is still CA (no context leaks)", async () => {
    const us = await import("@/app/api/stripe/webhook-us/route");
    const ca = await import("@/app/api/stripe/webhook/route");
    await us.POST(req(await sign(US_SECRET)));
    expect((await ca.POST(req(await sign(US_SECRET)))).status).toBe(400);
    expect((await ca.POST(req(await sign(CA_SECRET)))).status).toBe(200);
  });
});
describe("the US route's studio-platform read (Codex P1)", () => {
  it("GAP: a row with NO recorded platform is a pre-#1821 CA account: the unbound path (acknowledged) even when the jurisdiction read would fail; it is not read", async () => {
    bind.studioId = "studio-1";
    bind.jurisdiction = { ok: false, reason: "read_failed" };
    const { POST } = await import("@/app/api/stripe/webhook-us/route");
    expect((await POST(req(await sign(US_SECRET)))).status).toBe(200);
  });
  it("CONTROL: the same delivery on a row that records US is claimed and acknowledged", async () => {
    bind.studioId = "studio-1";
    bind.platform = "US";
    const { POST } = await import("@/app/api/stripe/webhook-us/route");
    expect((await POST(req(await sign(US_SECRET)))).status).toBe(200);
    expect(claims.n).toBe(1);
  });
  it.each(["missing", "invalid"])("a SUCCESSFUL read that finds no usable US studio (%s) is the unbound-account path: acknowledged, claimed", async (reason) => {
    bind.studioId = "studio-1";
    bind.jurisdiction = { ok: false, reason };
    const { POST } = await import("@/app/api/stripe/webhook-us/route");
    expect((await POST(req(await sign(US_SECRET)))).status).toBe(200);
    expect(claims.n).toBe(1);
  });
  it("a CA studio's event on the US route is unbound (acknowledged), and the CA route never reads the jurisdiction", async () => {
    bind.studioId = "studio-1";
    bind.jurisdiction = { ok: true, jurisdiction: { country: "CA", currency: "cad" } };
    const us = await import("@/app/api/stripe/webhook-us/route");
    expect((await us.POST(req(await sign(US_SECRET)))).status).toBe(200);
    bind.jurisdiction = { ok: false, reason: "read_failed" };
    const ca = await import("@/app/api/stripe/webhook/route");
    expect((await ca.POST(req(await sign(CA_SECRET)))).status).toBe(200);
  });
});
describe("the US route decides from the (account id, event mode) row it matched, never from another mode's row (Codex TReG)", () => {
  const mismatchLogged = () => (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.some((c) => String(c[0]).includes("stripe_webhook_studio_platform_mismatch"));
  it("a studio with a CA-owned TEST account and a US-owned LIVE account: the live event on the US route is applied, not treated as unbound", async () => {
    bind.studioId = "studio-1";
    bind.platform = "CA";
    bind.extra = [{ studio_id: "studio-1", stripe_account_id: "acct_live", stripe_livemode: true, stripe_platform: "US" }];
    BODY = bodyFor("acct_live", true);
    const { POST } = await import("@/app/api/stripe/webhook-us/route");
    expect((await POST(req(await sign(US_SECRET)))).status).toBe(200);
    expect(mismatchLogged()).toBe(false);
  });
  it("CONTROL: the same studio's TEST event on the US route (the CA-owned account) is the unbound path", async () => {
    bind.studioId = "studio-1";
    bind.platform = "CA";
    bind.extra = [{ studio_id: "studio-1", stripe_account_id: "acct_live", stripe_livemode: true, stripe_platform: "US" }];
    const { POST } = await import("@/app/api/stripe/webhook-us/route");
    expect((await POST(req(await sign(US_SECRET)))).status).toBe(200);
    expect(mismatchLogged()).toBe(true);
  });
  it("a recorded US row is accepted even when the studio's jurisdiction row says otherwise; the jurisdiction is not consulted", async () => {
    bind.studioId = "studio-1";
    bind.platform = "US";
    bind.jurisdiction = { ok: false, reason: "read_failed" };
    const { POST } = await import("@/app/api/stripe/webhook-us/route");
    expect((await POST(req(await sign(US_SECRET)))).status).toBe(200);
    expect(mismatchLogged()).toBe(false);
  });
  it("an event whose mode matches no row (the live account named with a test event) binds to nothing", async () => {
    bind.studioId = null;
    bind.extra = [{ studio_id: "studio-1", stripe_account_id: "acct_live", stripe_livemode: true, stripe_platform: "US" }];
    BODY = bodyFor("acct_live", false);
    const { POST } = await import("@/app/api/stripe/webhook-us/route");
    expect((await POST(req(await sign(US_SECRET)))).status).toBe(200);
    expect(mismatchLogged()).toBe(false);
  });
});
