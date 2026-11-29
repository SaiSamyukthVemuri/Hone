import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// HON-90 (Codex P1): the platform that owns an EXISTING connected account is RECORDED (0402 studio_payment_settings.stripe_platform), not
// derived from the studio's country. A US-stamped studio provisioned before #1821 holds an account the Canadian platform owns.
const h = vi.hoisted(() => ({
  jurisdiction: { ok: true, jurisdiction: { country: "US", currency: "usd" } } as Record<string, unknown>,
  rows: [] as Array<Record<string, unknown>>,
  rowsError: false,
  jurisdictionReads: 0,
  forCalls: [] as string[],
}));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async () => {
    h.jurisdictionReads += 1;
    return h.jurisdiction;
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ not: () => ({ limit: async () => (h.rowsError ? { data: null, error: { code: "x" } } : { data: h.rows, error: null }) }) }) }),
    }),
  }),
}));
const clients = vi.hoisted(() => ({ ca: { who: "CA" }, us: { who: "US" } }));
vi.mock("@/lib/stripe/server", () => ({
  getStripe: () => clients.ca,
  getStripeFor: (p: string) => { h.forCalls.push(p); return p === "US" ? clients.us : clients.ca; },
}));

import { requireStripeForStudio, resolveStudioPlatform } from "@/lib/stripe/studio-platform";
import { runWithWebhookPlatform, usWebhookStudioPlatform } from "@/lib/stripe/webhook-platform";

const body = (n: string) => n.padEnd(40, "A1b2C3d4E5");
const ENV_BOTH = { STRIPE_SECRET_KEY: `sk_test_${body("ca")}`, STRIPE_SECRET_KEY_US: `sk_test_${body("us")}` };
const ENV_CA_ONLY = { STRIPE_SECRET_KEY: `sk_test_${body("ca")}` };
const US = { ok: true, jurisdiction: { country: "US", currency: "usd" } };
const CA = { ok: true, jurisdiction: { country: "CA", currency: "cad" } };
const row = (stripe_platform: unknown) => ({ stripe_account_id: "acct_1", stripe_platform });

beforeEach(() => { h.jurisdiction = US; h.rows = []; h.rowsError = false; h.jurisdictionReads = 0; h.forCalls.length = 0; });

describe("an existing account is serviced by the platform that OWNS it, not the studio's country", () => {
  it("a US-stamped studio whose account is recorded CA (created before #1821): existing_account resolves to CA even though the US platform is configured", async () => {
    h.rows = [row("CA")];
    expect(await resolveStudioPlatform("s", "existing_account", ENV_BOTH)).toEqual({ ok: true, platform: "CA" });
    expect(await requireStripeForStudio("s", "existing_account")).toBe(clients.ca);
    expect(h.forCalls).toEqual([]);
  });
  it("the same studio resolves to CA even when the US platform is NOT configured (it never needs it)", async () => {
    h.rows = [row("CA")];
    expect(await resolveStudioPlatform("s", "existing_account", ENV_CA_ONLY)).toEqual({ ok: true, platform: "CA" });
  });
  it("NEW money for that studio is refused: the account's owner and the studio's country disagree", async () => {
    h.rows = [row("CA")];
    expect(await resolveStudioPlatform("s", "new_money", ENV_BOTH)).toEqual({ ok: false, reason: "platform_mismatch" });
    await expect(requireStripeForStudio("s", "new_money")).rejects.toMatchObject({ reason: "platform_mismatch" });
  });
  it("recorded US on a US studio: both purposes resolve to the US platform; recorded CA on a CA studio: both to CA", async () => {
    h.rows = [row("US")];
    for (const purpose of ["existing_account", "new_money"] as const) expect(await resolveStudioPlatform("s", purpose, ENV_BOTH)).toEqual({ ok: true, platform: "US" });
    h.jurisdiction = CA;
    h.rows = [row("CA")];
    for (const purpose of ["existing_account", "new_money"] as const) expect(await resolveStudioPlatform("s", purpose, ENV_BOTH)).toEqual({ ok: true, platform: "CA" });
  });
  it("a recorded US account whose US platform is not configured refuses, and never falls back to CA", async () => {
    h.rows = [row("US")];
    expect(await resolveStudioPlatform("s", "existing_account", ENV_CA_ONLY)).toEqual({ ok: false, reason: "platform_not_configured" });
  });
  it("NULL recorded platform falls back to the verified jurisdiction", async () => {
    h.rows = [row(null)];
    expect(await resolveStudioPlatform("s", "existing_account", ENV_BOTH)).toEqual({ ok: true, platform: "US" });
    h.jurisdiction = CA;
    expect(await resolveStudioPlatform("s", "existing_account", ENV_BOTH)).toEqual({ ok: true, platform: "CA" });
  });
  it("no jurisdiction row but a recorded owner: existing_account follows the record (CA or US); a legacy NULL still means CA", async () => {
    h.jurisdiction = { ok: false, reason: "missing" };
    h.rows = [row("US")];
    expect(await resolveStudioPlatform("s", "existing_account", ENV_BOTH)).toEqual({ ok: true, platform: "US" });
    h.rows = [row("CA")];
    expect(await resolveStudioPlatform("s", "existing_account", ENV_BOTH)).toEqual({ ok: true, platform: "CA" });
    h.rows = [row(null)];
    expect(await resolveStudioPlatform("s", "existing_account", ENV_BOTH)).toEqual({ ok: true, platform: "CA" });
    expect(await resolveStudioPlatform("s", "new_money", ENV_BOTH)).toEqual({ ok: false, reason: "missing" });
  });
  it("rows that record two different owners refuse; an unreadable binding refuses even with a good jurisdiction; a value outside CA/US is never guessed", async () => {
    h.rows = [row("CA"), row("US")];
    expect(await resolveStudioPlatform("s", "existing_account", ENV_BOTH)).toEqual({ ok: false, reason: "platform_mismatch" });
    h.rows = [];
    h.rowsError = true;
    expect(await resolveStudioPlatform("s", "existing_account", ENV_BOTH)).toEqual({ ok: false, reason: "read_failed" });
    h.rowsError = false;
    h.rows = [row("GB")];
    expect(await resolveStudioPlatform("s", "existing_account", ENV_BOTH)).toEqual({ ok: false, reason: "read_failed" });
  });
  it("no account at all: the jurisdiction decides, as before", async () => {
    expect(await resolveStudioPlatform("s", "new_money", ENV_BOTH)).toEqual({ ok: true, platform: "US" });
  });
});

describe("the US webhook route accepts an account only when the US platform owns it", () => {
  const onUs = <T,>(fn: () => Promise<T>) => runWithWebhookPlatform("US", fn);
  it("recorded CA on a US-stamped studio: a mismatch (an event on the US route for a CA-owned account is unbound)", async () => {
    h.rows = [row("CA")];
    expect(await onUs(() => usWebhookStudioPlatform("s"))).toBe("mismatch");
  });
  it("recorded US: ok, even if the studio's row now says something else", async () => {
    h.rows = [row("US")];
    h.jurisdiction = CA;
    expect(await onUs(() => usWebhookStudioPlatform("s"))).toBe("ok");
  });
  it("none recorded: the jurisdiction decides (US ok, CA mismatch)", async () => {
    h.rows = [row(null)];
    expect(await onUs(() => usWebhookStudioPlatform("s"))).toBe("ok");
    h.jurisdiction = CA;
    expect(await onUs(() => usWebhookStudioPlatform("s"))).toBe("mismatch");
  });
  it("a failed read is retryable, not a mismatch", async () => {
    h.rowsError = true;
    expect(await onUs(() => usWebhookStudioPlatform("s"))).toBe("read_failed");
  });
  it("the CA route (no US context) reads nothing and is unchanged", async () => {
    h.rows = [row("CA")];
    expect(await usWebhookStudioPlatform("s")).toBe("ok");
    expect(h.jurisdictionReads).toBe(0);
  });
});
