// @vitest-environment jsdom
import { replayPair } from "../../helpers/replay";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  role: "owner", exempt: null as null | { exempt: boolean }, exemptError: null as null | { code: string }, country: "US" as "US" | "CA" | null, acceptance: null as null | { accepted_at: string }, setting: null as null | { enabled: boolean; fee_bps: number; wording_version: string; terms_set_at?: string }, error: null as null | { code: string }, hangs: false,
  answer: "ok" as string, rpcs: [] as Array<{ name: string; args: Record<string, unknown> }>, stripe: 0, refreshed: 0, feeReads: 0, countryReads: 0, took: true as boolean | null, since: null as null | string[], wording: "draft-test", opened: "not_new" as string,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p-1", role: s.role }, studio: { id: "st-1" } }) }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async () => (s.countryReads++, s.country ? { ok: true, jurisdiction: { country: s.country, currency: s.country === "US" ? "usd" : "cad" } } : { ok: false, reason: "read_failed" }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      s.feeReads++;
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q;
      q.gte = (column: string, since: string) => { s.since = [column, since]; return q; };
      q.maybeSingle = async () => table === "studio_platform_fee_exemptions" && (s.exemptError || !s.hangs) ? { data: s.exemptError || s.error ? null : s.exempt, error: s.exemptError ?? s.error } : s.hangs ? new Promise(() => undefined) : ({ data: s.error ? null : table === "studio_platform_fee_acceptances" ? s.acceptance : s.setting, error: s.error });
      return q;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === "studio_took_card_payment") { s.feeReads++; return s.took === null ? { data: null, error: { code: "57014" } } : { data: s.took, error: null }; }
      s.rpcs.push({ name, args }); return { data: name === "open_studio_platform_fee" ? s.opened : s.answer, error: null }; },
  }),
}));
vi.mock("@/lib/billing/platform-fee-copy", async (original) => {
  const real = await original<typeof import("@/lib/billing/platform-fee-copy")>();
  return Object.defineProperty({ ...real }, "PLATFORM_FEE_WORDING_VERSION", { get: () => s.wording, enumerable: true });
});
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined }));
vi.mock("@/lib/stripe/account", () => ({
  createOrLoadConnectedAccountForStudio: async () => { s.stripe++; return { stripeAccountId: "acct_1" }; },
  createConnectOnboardingLink: async () => "https://connect.example.test/setup",
  createExpressDashboardLoginLink: vi.fn(), refreshAccountStatusFromStripe: vi.fn(),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false, getAppOrigin: () => "https://example.test" }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => { s.refreshed++; } }),
  redirect: (to: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` }); },
}));
const { readPlatformFeeStatus } = await import("@/lib/billing/platform-fee-acceptance");
const { acceptPlatformFeeAction } = await import("@/app/(app)/settings/payments/platform-fee-actions");
const { startStripeConnectOnboardingAction } = await import("@/app/(app)/settings/payments/actions");
const { PlatformFeeCard } = await import("@/app/(app)/settings/payments/PlatformFeeCard");
const copy = await import("@/lib/billing/platform-fee-copy");

const WORDING = "2026-12-01";
beforeEach(() => {
  vi.stubEnv("HONE_PLATFORM_FEE", "on");
  Object.assign(s, { role: "owner", exempt: null, exemptError: null, country: "US", acceptance: null, setting: { enabled: false, fee_bps: 50, wording_version: WORDING }, error: null, hangs: false, answer: "ok", rpcs: [], stripe: 0, refreshed: 0, feeReads: 0, countryReads: 0, took: true, wording: "2026-12-01", opened: "not_new" });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.replaceChildren(); vi.unstubAllEnvs(); vi.useRealTimers(); });
async function mount(state: Parameters<typeof PlatformFeeCard>[0]["state"]) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root?.render(createElement(PlatformFeeCard, { state })));
  return host;
}

const setupOpens = () => expect(startStripeConnectOnboardingAction()).rejects.toMatchObject({ digest: expect.stringContaining("connect.example.test") });

describe("a US studio with a prepared fee accepts before it connects Stripe", () => {
  it("Stripe setup is refused until the owner accepted, and nothing reaches Stripe", async () => {
    expect(await startStripeConnectOnboardingAction()).toEqual({ ok: false, error: copy.PLATFORM_FEE_ACCEPT_FIRST });
    s.error = { code: "57014" };
    expect(await startStripeConnectOnboardingAction()).toEqual({ ok: false, error: copy.PLATFORM_FEE_CHECK_FAILED });
    expect(s.stripe).toBe(0);
    s.error = null; s.acceptance = { accepted_at: "2026-12-23T10:00:00Z" };
    await setupOpens();
  });
  it("with the platform switch off, pressing the Stripe button reads nothing for the fee", async () => {
    vi.stubEnv("HONE_PLATFORM_FEE", "");
    await setupOpens();
    expect([s.countryReads, s.feeReads]).toEqual([0, 0]);
  });
  it("only an acceptance since the last change of rate or wording is asked for", async () => {
    s.setting = { enabled: false, fee_bps: 50, wording_version: WORDING, terms_set_at: "2026-12-20T10:00:00.123456+00:00" };
    await readPlatformFeeStatus("st-1");
    expect(s.since).toEqual(["accepted_at", "2026-12-20T10:00:00.123456+00:00"]);
  });
  it("accepted is not the same as switched on", async () => {
    s.acceptance = { accepted_at: "2026-12-23T10:00:00Z" };
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "accepted", currency: "usd", required: true, acceptedAt: "2026-12-23T10:00:00Z", enabled: false });
    s.setting = { enabled: true, fee_bps: 50, wording_version: WORDING };
    expect(await readPlatformFeeStatus("st-1")).toMatchObject({ enabled: true });
  });
  it("an accepted fee stays accepted when Hone later shows newer words; a fee prepared with other words is not offered", async () => {
    s.setting = { enabled: true, fee_bps: 50, wording_version: "an earlier version" };
    s.acceptance = { accepted_at: "2026-12-23T10:00:00Z" };
    expect(await readPlatformFeeStatus("st-1")).toMatchObject({ kind: "accepted", enabled: true });
    s.acceptance = null;
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "not_open" });
  });
  it("a read that never answers ends after two seconds: Stripe setup waits, and says so", async () => {
    s.hangs = true;
    vi.useFakeTimers();
    const answer = startStripeConnectOnboardingAction();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await answer).toEqual({ ok: false, error: copy.PLATFORM_FEE_CHECK_FAILED });
  });
});

describe("a Canadian studio that already takes card payments is never held up", () => {
  beforeEach(() => { s.country = "CA"; });
  it("prepared: the owner is shown the fee, and Stripe setup stays open without an answer", async () => {
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "needs_acceptance", currency: "cad", required: false, startsNow: false });
    await setupOpens();
  });
  it("not prepared or a failed read: nothing is shown and nothing is asked", async () => {
    s.setting = null;
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "hidden" });
    await setupOpens();
    s.error = { code: "57014" };
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "hidden" });
    await setupOpens();
  });
});

describe("a Canadian studio that never took a card payment: the same rule as in the US", () => {
  beforeEach(() => { s.country = "CA"; s.took = false; });
  it("not prepared, and the words are a draft: it reads that card payments are not open yet, and can connect Stripe", async () => {
    Object.assign(s, { setting: null, wording: "draft-test" });
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "not_open" });
    await setupOpens();
  });
  it("prepared: Stripe setup is refused until the owner accepted, also when the fee cannot be read", async () => {
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "needs_acceptance", currency: "cad", required: true, startsNow: true });
    expect(await startStripeConnectOnboardingAction()).toEqual({ ok: false, error: copy.PLATFORM_FEE_ACCEPT_FIRST });
    s.error = { code: "57014" };
    expect(await startStripeConnectOnboardingAction()).toEqual({ ok: false, error: copy.PLATFORM_FEE_CHECK_FAILED });
    expect(s.stripe).toBe(0);
    s.error = null; s.acceptance = { accepted_at: "2026-12-23T10:00:00Z" };
    await setupOpens();
  });
  it("unknown whether it ever took one: it is not held up here, the payment itself still is", async () => {
    s.took = null;
    await setupOpens();
  });
  it("the switch of the platform is off: nothing is shown, read or asked", async () => {
    vi.stubEnv("HONE_PLATFORM_FEE", "");
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "hidden" });
    await setupOpens();
    expect(s.feeReads).toBe(0);
  });
});

describe("where no fee was prepared", () => {
  const changes = [() => { s.setting = null; }, () => { s.setting = { enabled: false, fee_bps: 25, wording_version: WORDING }; }, () => { s.error = { code: "PGRST205" }; }];
  it.each([["US", "not_open"], ["CA", "hidden"], [null, "hidden"]] as const)("country %s: %s, and Stripe setup stays open; also before migration 0597 and with another rate", async (country, kind) => {
    s.country = country;
    for (const change of changes) {
      s.error = null; change();
      expect(await readPlatformFeeStatus("st-1")).toEqual({ kind });
      await setupOpens();
    }
  });
  it.each([["US", "not_open"], ["CA", "hidden"]] as const)("the switch of the platform is off (%s): %s, with no read but the exemption in the US, and Stripe setup stays open", async (country, kind) => {
    vi.stubEnv("HONE_PLATFORM_FEE", "");
    s.country = country;
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind });
    await setupOpens();
    expect(s.feeReads).toBe(country === "US" ? 1 : 0);
  });
});

describe("a studio with a recorded exemption neither sees nor accepts the fee", () => {
  it.each([["US", "on"], ["US", ""], ["CA", "on"], ["CA", ""]] as const)("%s, switch %j: nothing is shown and Stripe setup is open", async (country, value) => {
    vi.stubEnv("HONE_PLATFORM_FEE", value);
    Object.assign(s, { country, exempt: { exempt: true }, setting: null, took: false });
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "hidden" });
    await setupOpens();
  });
  it("ended: the normal rule is back, and nothing is accepted by itself", async () => {
    Object.assign(s, { exempt: { exempt: false }, setting: null });
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "not_open" });
  });
  it("an exemption that cannot be read is never taken for none", async () => {
    s.exemptError = { code: "57014" };
    expect(await readPlatformFeeStatus("st-1")).toMatchObject({ kind: "unreadable" });
    vi.stubEnv("HONE_PLATFORM_FEE", "");
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "hidden" });
  });
});

const answer = (fields: Record<string, string> = {}) => {
  const form = new FormData();
  for (const [name, value] of Object.entries({ agreed: "on", wording: s.wording, ...fields })) form.set(name, value);
  return acceptPlatformFeeAction(form);
};
const SAVED = () => ({ p_studio_id: "st-1", p_practitioner_id: "p-1", p_fee_bps: 50, p_wording_version: s.wording });

describe("a studio that never took a card payment opens the fee itself", () => {
  beforeEach(() => { Object.assign(s, { took: false, setting: null, wording: "2027-01-01", opened: "ok" }); });
  it.each(["US", "CA"] as const)("%s: it is asked before it connects Stripe, and no operator prepares anything", async (country) => {
    s.country = country;
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "needs_acceptance", currency: country === "US" ? "usd" : "cad", required: true, startsNow: true });
    expect(await startStripeConnectOnboardingAction()).toMatchObject({ error: copy.PLATFORM_FEE_ACCEPT_FIRST });
    expect(s.stripe).toBe(0);
  });
  it("words that are still a draft are never offered", async () => {
    s.wording = "draft-2027-01-01";
    expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "not_open" });
  });
  it.each([
    ["https://hone.care", false], ["https://www.hone.care/", false], ["", false], ["hone.care", false], ["www.hone.care", false], [" https://hone.care", false], ['"https://hone.care"', false],
    ["https://hone.care.", false], ["https://test.example", false], ["https://hone-other.vercel.app", false], ["hone-staging-kappa.vercel.app", false], ["https://hone-staging-kappa.vercel.app.hone.care", false],
    ["https://localhost.hone.care", false], ["http://localhost:3000.hone.care", false],
    ["https://hone-staging-kappa.vercel.app", true], ["https://hone-staging-kappa.vercel.app/", true], ["http://localhost:3715", true],
  ] as const)("words written for the test site, at address %j: offered and saved only on a test site", async (origin, taken) => {
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", origin);
    s.wording = "test-site-2027-01-01";
    expect((await readPlatformFeeStatus("st-1")).kind).toBe(taken ? "needs_acceptance" : "not_open");
    expect((await answer()).ok).toBe(taken);
    expect(s.rpcs).toHaveLength(taken ? 1 : 0);
    s.setting = { enabled: false, fee_bps: 50, wording_version: s.wording };
    expect((await readPlatformFeeStatus("st-1")).kind, "also when an operator prepared these words").toBe(taken ? "needs_acceptance" : "not_open");
  });
  it("a studio that took a card payment, or of which that is unknown, is not asked by itself", async () => {
    for (const took of [true, null]) {
      s.took = took;
      expect(await readPlatformFeeStatus("st-1")).toEqual({ kind: "not_open" });
    }
  });
  it("one press accepts and switches on in one database command", async () => {
    expect(await answer()).toEqual({ ok: true });
    expect(s.rpcs).toEqual([{ name: "open_studio_platform_fee", args: SAVED() }]);
  });
  it("a fee an operator stopped is only accepted again, never switched on by the owner", async () => {
    s.opened = "operator";
    expect(await answer()).toEqual({ ok: true });
    expect(s.rpcs.map((call) => call.name)).toEqual(["open_studio_platform_fee", "accept_studio_platform_fee"]);
  });
  it.each(["refused_exempt", "refused_region", "refused_draft_wording", "not_found"])("the database answers %s: nothing is saved, and it says so", async (opened) => {
    s.opened = opened;
    expect(await answer()).toMatchObject({ ok: false, error: expect.stringContaining("Nothing was changed") });
    expect(s.rpcs).toHaveLength(1);
  });
});

describe("the owner's press", () => {
  it("for a studio that already took card payments: saves the rate, the wording version and the person, and switches nothing on", async () => {
    expect(await answer()).toEqual({ ok: true });
    expect(s.rpcs).toEqual([{ name: "open_studio_platform_fee", args: SAVED() }, { name: "accept_studio_platform_fee", args: SAVED() }]);
  });
  it.each([["the box is not ticked", { agreed: "" }, "Tick the box"], ["the page shows older words", { wording: "2020-01-01" }, "These words changed"]] as const)("%s: refused on the server, nothing saved", async (_name, fields, error) => {
    expect(await answer(fields)).toMatchObject({ ok: false, error: expect.stringContaining(error) });
    expect(s.rpcs).toEqual([]);
  });
  it.each(["", "off", "true"])("a page from before the switch went off (%j): refused on the server, nothing saved", async (value) => {
    vi.stubEnv("HONE_PLATFORM_FEE", value);
    expect(await answer()).toMatchObject({ ok: false, error: expect.stringContaining("cannot be accepted right now") });
    expect(s.rpcs).toEqual([]);
  });
  it.each(["practitioner", "receptionist"])("a %s cannot accept", async (role) => {
    s.role = role;
    expect(await answer()).toEqual({ ok: false, error: "Only the studio owner can accept this fee." });
    expect(s.rpcs).toEqual([]);
  });
  it("an answer that was not saved says so, and names support when only Hone can go on", async () => {
    s.answer = "invalid_input";
    expect(await answer()).toMatchObject({ ok: false, error: expect.stringContaining("Try again in a moment") });
    s.answer = "not_prepared";
    expect(await answer()).toMatchObject({ ok: false, error: expect.stringContaining("Contact Hone support") });
  });
});

describe("the card", () => {
  it.each(["usd", "cad"] as const)("explains the fee with the $100 example in %s, Stripe's own fees and refunds, then takes the answer", async (currency) => {
    const host = await mount({ kind: "needs_acceptance", currency, required: true, startsNow: true });
    const text = host.textContent ?? "";
    for (const part of ["0.5%", `$100.00 ${currency.toUpperCase()}`, `$0.50 ${currency.toUpperCase()}`, "including any tax on the treatment", "Stripe charges its own processing fees separately", "not on their receipt", "A full refund returns all of it", "Cash"]) expect(text).toContain(part);
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/terms#payment-processing");
    const button = host.querySelector("button");
    const box = host.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    expect(button?.textContent).toBe(copy.PLATFORM_FEE_ACCEPT_LABEL);
    expect(box.checked).toBe(false);
    expect(box.closest("label")?.textContent).toBe("I agree that Hone will deduct a 0.5% platform fee from eligible client payments processed through Hone, in addition to payment processing fees.");
    await act(async () => button?.click());
    expect(s.rpcs).toEqual([]);
    await act(async () => box.click());
    await act(async () => button?.click());
    expect(s.rpcs.map((call) => call.name)).toEqual(["open_studio_platform_fee", "accept_studio_platform_fee"]);
    expect(s.refreshed).toBe(1);
  });
  it.each([true, false])("says that the fee starts at once only where the owner's answer switches it on: %s", async (startsNow) => {
    const host = await mount({ kind: "needs_acceptance", currency: "cad", required: startsNow, startsNow });
    expect(host.textContent?.includes("The fee starts as soon as you accept.")).toBe(startsNow);
  });
  it("once accepted it shows the date and whether it is on, without a button", async () => {
    const host = await mount({ kind: "accepted", currency: "cad", required: false, acceptedOn: "Dec 23, 2026", enabled: false });
    expect(host.textContent).toContain("Accepted on Dec 23, 2026.");
    expect(host.textContent).toContain("The fee is not switched on for your studio yet.");
    expect(host.textContent).not.toContain("refuses");
    expect(host.querySelector("button")).toBeNull();
  });
  it.each(["usd", "cad"] as const)("a studio that needs the fee first (%s) reads that card payments are refused until it is on", async (currency) => {
    const host = await mount({ kind: "accepted", currency, required: true, acceptedOn: "Dec 23, 2026", enabled: false });
    expect(host.textContent).toContain("Until it is, Hone refuses card payments for treatments and charges nothing.");
  });
  it("a studio without a prepared fee that needs one reads, before it connects Stripe, that payments are refused and what comes first", async () => {
    const host = await mount({ kind: "not_open" });
    expect(host.querySelector("h3")?.textContent).toBe("Card payments for treatments are not open for this studio yet");
    for (const part of ["You can connect Stripe now", "refuses each one and charges nothing", "0.5% platform fee", "Contact Hone support"]) expect(host.textContent).toContain(part);
    expect(host.querySelector("button")).toBeNull();
  });
  it("no em dash in any of the words", () => {
    expect(JSON.stringify({ ...copy })).not.toContain(String.fromCharCode(8212));
  });
});

it("[seed 7026] concurrent acceptance binds both writes to one actor, rate and wording", async () => {
  expect(await replayPair(() => answer())).toEqual([{ ok: true }, { ok: true }]);
  const writes = s.rpcs.filter(call => call.name === "accept_studio_platform_fee");
  expect(writes.map(call => call.args)).toEqual([SAVED(), SAVED()]);
  expect(s.stripe).toBe(0);
});
