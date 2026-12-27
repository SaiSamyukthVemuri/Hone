import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { botCheckProtects, botCheckSiteKey, isBotCheckRefusal, usableBotToken } from "@/lib/auth/bot-check";
import { forgetBotCheckReading, supabaseEnforcesBotCheck } from "@/lib/auth/bot-check-enforced";
import { checkoutAllowedFor, isSelfServeCheckoutEnabled } from "@/lib/subscriptions/plans";

const REAL_SHAPE = "0x4AAAAAAAfixturefixture01";
const DUMMY = "1x00000000000000000000AA";
const ROOT = path.resolve(__dirname, "../../..");

describe("the bot check key", () => {
  it.each([[undefined, false, false], ["", false, false], ["soon", false, false], [DUMMY, true, false], [REAL_SHAPE, true, true]])(
    "%s: shows the check %s, protects %s", (key, shown, protects) => {
      const env = { HONE_TURNSTILE_SITE_KEY: key };
      expect(botCheckSiteKey(env) !== null).toBe(shown);
      expect(botCheckProtects(env)).toBe(protects);
    });

  it("passes on only a token of a sane size", () => {
    expect([undefined, "", 7, "x".repeat(2049), "tok"].map(usableBotToken)).toEqual([undefined, undefined, undefined, undefined, "tok"]);
  });

  it("knows Supabase's refusal by its code and by its text", () => {
    expect(isBotCheckRefusal({ message: "x", code: "captcha_failed" })).toBe(true);
    expect(isBotCheckRefusal({ message: "captcha verification process failed", status: 500 })).toBe(true);
    expect(isBotCheckRefusal({ message: "Signups not allowed for otp" })).toBe(false);
  });
});

describe("real public sales are closed without the bot check", () => {
  const LIVE = {
    HONE_SELF_SERVE_CHECKOUT_ENABLED: "true", HONE_BILLING_STRIPE_SECRET_KEY: "rk_live_fixture", HONE_BILLING_WEBHOOK_SECRET: "whsec_fixture",
    NEXT_PUBLIC_APP_ORIGIN: "https://hone.care", VERCEL: "1", VERCEL_ENV: "production",
  };
  it.each([[undefined, false], [DUMMY, false], [REAL_SHAPE, true]])("with the site key %s: %s", (key, open) => {
    const env = { ...LIVE, HONE_TURNSTILE_SITE_KEY: key };
    expect(isSelfServeCheckoutEnabled(env)).toBe(open);
    expect(checkoutAllowedFor(env, "stranger@example.test")).toBe(open);
  });
  it("an invited buyer on the list does not need it", () => {
    const env = { ...LIVE, HONE_SELF_SERVE_CHECKOUT_ENABLED: "false", HONE_BILLING_ACCEPTANCE_EMAILS: "buyer@example.test" };
    expect(checkoutAllowedFor(env, "buyer@example.test")).toBe(true);
    expect(checkoutAllowedFor(env, "stranger@example.test")).toBe(false);
  });
});

describe("whether Supabase itself demands the bot check", () => {
  const answer = (status: number, body: unknown) => vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
  beforeEach(() => {
    forgetBotCheckReading();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://auth.example.test");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("is yes only when a request without a token is refused for that reason, and names no address", async () => {
    const f = answer(400, { error_code: "captcha_failed", msg: "captcha protection: request disallowed (no captcha_token found)" });
    vi.stubGlobal("fetch", f);
    expect(await supabaseEnforcesBotCheck()).toBe(true);
    expect(f.mock.calls[0][0]).toBe("https://auth.example.test/auth/v1/otp");
    expect(f.mock.calls[0][1]?.body).toBe("{}");
  });
  it.each([
    ["it complains about the missing address instead", 400, { error_code: "validation_failed" }],
    ["it is rate limited", 429, { error_code: "over_request_rate_limit" }],
    ["it is down", 503, {}],
  ])("is no when %s", async (_label, status, body) => {
    vi.stubGlobal("fetch", answer(status, body));
    expect(await supabaseEnforcesBotCheck()).toBe(false);
  });
  it("is no when the request fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    expect(await supabaseEnforcesBotCheck()).toBe(false);
  });
  it("asks again after a minute when the answer was no, and after ten when it was yes", async () => {
    vi.useFakeTimers();
    const f = answer(400, { error_code: "validation_failed" });
    vi.stubGlobal("fetch", f);
    await supabaseEnforcesBotCheck();
    await supabaseEnforcesBotCheck();
    expect(f).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(61_000);
    const yes = answer(400, { error_code: "captcha_failed" });
    vi.stubGlobal("fetch", yes);
    expect(await supabaseEnforcesBotCheck()).toBe(true);
    vi.advanceTimersByTime(9 * 60_000);
    await supabaseEnforcesBotCheck();
    expect(yes).toHaveBeenCalledTimes(1);
  });
});

describe("every call that Supabase checks for a token sends one", () => {
  // Supabase asks for a token on /otp, /signup, /recover, /resend, /magiclink, /sso and the password grant; not on /verify, the
  // code exchange, a refresh, Google's redirect or a call with the service role key.
  const CHECKED = /\.auth\s*\.(signInWithOtp|signUp|signInWithPassword|resetPasswordForEmail|resend|signInWithSSO|signInAnonymously|signInWithWeb3)\(/g;
  const callers = execFileSync("git", ["ls-files", "app", "lib", "components"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter((f) => /\.tsx?$/.test(f))
    .flatMap((f) => [...readFileSync(path.join(ROOT, f), "utf8").matchAll(CHECKED)].map((m) => ({ f, call: m[1] })));

  it("there are exactly two, and both pass the token on", () => {
    expect(callers).toEqual([
      { f: "app/(auth)/login/actions.ts", call: "signInWithOtp" },
      { f: "app/signup/actions.ts", call: "signInWithOtp" },
    ]);
    for (const { f } of callers) expect(readFileSync(path.join(ROOT, f), "utf8")).toContain("...(captchaToken ? { captchaToken } : {})");
  });
});
