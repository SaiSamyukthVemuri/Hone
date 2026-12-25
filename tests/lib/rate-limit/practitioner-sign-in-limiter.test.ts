import { beforeEach, describe, expect, it, vi } from "vitest";
type LimitCall = { prefix: string; key: string };
const calls: LimitCall[] = [];
const budget = new Map<string, number>();
const scenario = { throws: false };
vi.mock("@upstash/ratelimit", () => {
  class Ratelimit {
    prefix: string;
    max: number;
    constructor(opts: { prefix: string; limiter: { max: number } }) {
      this.prefix = opts.prefix;
      this.max = opts.limiter.max;
    }
    static slidingWindow(max: number) {
      return { max };
    }
    async limit(key: string) {
      if (scenario.throws) throw new Error("upstash down");
      calls.push({ prefix: this.prefix, key });
      const id = `${this.prefix}|${key}`;
      const used = (budget.get(id) ?? 0) + 1;
      budget.set(id, used);
      return { success: used <= this.max, reset: Date.now() + 60_000 };
    }
  }
  return { Ratelimit };
});
vi.mock("@upstash/redis", () => ({ Redis: class {} }));
process.env.UPSTASH_REDIS_REST_URL = "https://fake.upstash.io";
process.env.UPSTASH_REDIS_REST_TOKEN = "fake-token";
process.env.SIGNIN_BROWSER_COOKIE_SECRET = "test-secret-for-sign-in-browser-cookie-0123456789";
process.env.APPOINTMENT_SIGNING_SECRET = "test-appointment-signing-secret-0123456789abcdef";
const { limitPractitionerSignInCode, limitPractitionerSignInLink } = await import("@/lib/rate-limit/public");
const { issueSignInBrowserCookie, signInBrowserId } = await import("@/lib/auth/sign-in-browser");
const EMAIL = "jane.doe@example.com";
function fromIp(n: number): Headers {
  return new Headers({ "x-real-ip": `198.51.100.${n}` });
}
beforeEach(() => {
  calls.length = 0;
  budget.clear();
  scenario.throws = false;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("practitioner sign-in code limiter", () => {
  it("refuses the 11th guess for one address even when every guess comes from a new IP", async () => {
    const results = [];
    for (let i = 1; i <= 11; i++) results.push(await limitPractitionerSignInCode({ headers: fromIp(i), email: EMAIL }));
    expect(results.slice(0, 10).every((r) => r.allowed)).toBe(true);
    expect(results[10].allowed).toBe(false);
  });

  it("never stores the raw address or IP as a key", async () => {
    await limitPractitionerSignInCode({ headers: fromIp(1), email: EMAIL });
    expect(calls.map((c) => c.key).join(" ")).not.toMatch(/jane|198\.51/);
  });

  it("keeps its own budget, separate from the sign-in link's", async () => {
    await limitPractitionerSignInLink({ headers: fromIp(1), email: EMAIL });
    await limitPractitionerSignInCode({ headers: fromIp(1), email: EMAIL });
    const linkPrefixes = new Set(calls.filter((c) => c.prefix.includes("_link_")).map((c) => c.prefix));
    const codePrefixes = new Set(calls.filter((c) => c.prefix.includes("_code_")).map((c) => c.prefix));
    expect(linkPrefixes.size).toBe(3);
    expect(codePrefixes.size).toBe(2);
  });

  it("a flood of guesses for an address does not touch the sign-in link's budget", async () => {
    for (let i = 1; i <= 30; i++) await limitPractitionerSignInCode({ headers: fromIp(i), email: EMAIL });
    expect((await limitPractitionerSignInCode({ headers: fromIp(99), email: EMAIL })).allowed).toBe(false);
    expect((await limitPractitionerSignInLink({ headers: fromIp(99), email: EMAIL })).allowed).toBe(true);
  });

  it("a browser that signed in as this address keeps checking codes during a flood", async () => {
    for (let i = 1; i <= 30; i++) await limitPractitionerSignInCode({ headers: fromIp(i), email: EMAIL });
    const browserId = signInBrowserId(issueSignInBrowserCookie(EMAIL, { secure: true })!.value, EMAIL);
    expect((await limitPractitionerSignInCode({ headers: fromIp(99), email: EMAIL, browserId })).allowed).toBe(true);
  });

  it("a caller that asks for it is refused while the limiter backend is down, and allowed again once it works", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ask = () => limitPractitionerSignInLink({ headers: fromIp(1), email: EMAIL, refuseWhenDown: true });
    scenario.throws = true;
    expect(await ask()).toEqual({ allowed: false, retryAfterSeconds: 60 });
    scenario.throws = false;
    expect(await ask()).toEqual({ allowed: true });
  });

  it("the same caller is refused when the limiter was never set up", async () => {
    vi.resetModules();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    const fresh = await import("@/lib/rate-limit/public");
    expect(await fresh.limitPractitionerSignInLink({ headers: fromIp(1), email: EMAIL, refuseWhenDown: true })).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect(await fresh.limitPractitionerSignInLink({ headers: fromIp(1), email: EMAIL })).toEqual({ allowed: true });
    vi.unstubAllEnvs();
  });

  it("allows when the limiter backend is down, as every public limiter does", async () => {
    scenario.throws = true;
    expect(await limitPractitionerSignInCode({ headers: fromIp(1), email: EMAIL })).toEqual({ allowed: true });
  });
});

function realUserCookie(email = EMAIL): string {
  return issueSignInBrowserCookie(email, { secure: true })!.value;
}

async function linkRequests(n: number, at: (i: number) => { headers: Headers; email: string; browserId?: string | null }) {
  const results = [];
  for (let i = 1; i <= n; i++) results.push(await limitPractitionerSignInLink(at(i)));
  return results;
}

describe("practitioner sign-in link: a normal sign-in", () => {
  it("the first link request for an address is allowed", async () => {
    expect(await limitPractitionerSignInLink({ headers: fromIp(1), email: EMAIL })).toEqual({ allowed: true });
  });
});

describe("practitioner sign-in link: retries", () => {
  it("one person re-requesting six times from one network within the hour is not locked out", async () => {
    const results = await linkRequests(6, () => ({ headers: fromIp(1), email: EMAIL }));
    expect(results.every((r) => r.allowed)).toBe(true);
  });

  it("the seventh request inside 15 minutes from the same network waits", async () => {
    const results = await linkRequests(7, () => ({ headers: fromIp(1), email: EMAIL }));
    expect(results[6].allowed).toBe(false);
  });
});

describe("practitioner sign-in link: a targeted flood from many IPs", () => {
  it("caps the emails one address can be sent at 20 an hour, whatever the IPs", async () => {
    const results = await linkRequests(21, (i) => ({ headers: fromIp(i), email: EMAIL }));
    expect(results.slice(0, 20).every((r) => r.allowed)).toBe(true);
    expect(results[20].allowed).toBe(false);
  });

  it("the real user's browser that signed in before is still allowed after the flood", async () => {
    await linkRequests(40, (i) => ({ headers: fromIp(i), email: EMAIL }));
    const browserId = signInBrowserId(realUserCookie(), EMAIL);
    expect(browserId).not.toBeNull();
    const retries = await linkRequests(3, () => ({ headers: fromIp(200), email: EMAIL, browserId }));
    expect(retries.every((r) => r.allowed)).toBe(true);
  });

  it("the attacker cannot drain the browser's bucket without its cookie", async () => {
    await linkRequests(40, (i) => ({ headers: fromIp(i), email: EMAIL }));
    const prefixes = new Set(calls.map((c) => c.prefix));
    expect(prefixes.has("rl:practitioner_sign_in_link_browser")).toBe(false);
  });

  it.each([
    ["a forged cookie", "v1.AAAAAAAAAAAAAAAAAAAAAA.9999999999.forged"],
    ["a cookie earned by another address", realUserCookie("someone.else@example.com")],
    ["no cookie", undefined],
  ])("%s gets no bypass", async (_label, cookie) => {
    await linkRequests(21, (i) => ({ headers: fromIp(i), email: EMAIL }));
    const browserId = signInBrowserId(cookie, EMAIL);
    expect(browserId).toBeNull();
    expect((await limitPractitionerSignInLink({ headers: fromIp(201), email: EMAIL, browserId })).allowed).toBe(false);
  });

  it("an expired cookie gets no bypass", () => {
    const old = issueSignInBrowserCookie(EMAIL, { secure: true, now: Date.now() - 31 * 24 * 3600 * 1000 })!.value;
    expect(signInBrowserId(old, EMAIL)).toBeNull();
  });
});

describe("practitioner sign-in link: a shared office network", () => {
  it("twenty staff behind one IP, each asking twice at opening time, are all allowed", async () => {
    const results = await linkRequests(40, (i) => ({ headers: fromIp(1), email: `staff${(i - 1) % 20}@clinic.example.com` }));
    expect(results.every((r) => r.allowed)).toBe(true);
  });

  it("one IP spraying many addresses is still stopped", async () => {
    const results = await linkRequests(41, (i) => ({ headers: fromIp(1), email: `p${i}@example.com` }));
    expect(results[39].allowed).toBe(true);
    expect(results[40].allowed).toBe(false);
  });

  it("a refusal at the network step charges nothing for the address", async () => {
    await linkRequests(40, (i) => ({ headers: fromIp(1), email: `p${i}@example.com` }));
    calls.length = 0;
    await limitPractitionerSignInLink({ headers: fromIp(1), email: EMAIL });
    expect(calls.map((c) => c.prefix)).toEqual(["rl:practitioner_sign_in_link_ip"]);
  });
});

describe("practitioner sign-in link: answers and keys", () => {
  it("never stores the raw address, IP or browser id as a key", async () => {
    const browserId = signInBrowserId(realUserCookie(), EMAIL)!;
    await limitPractitionerSignInLink({ headers: fromIp(1), email: EMAIL });
    await limitPractitionerSignInLink({ headers: fromIp(1), email: EMAIL, browserId });
    const keys = calls.map((c) => c.key).join(" ");
    expect(keys).not.toMatch(/jane|198\.51/);
    expect(keys).not.toContain(browserId);
  });

  it("allows when the limiter backend is down", async () => {
    scenario.throws = true;
    expect(await limitPractitionerSignInLink({ headers: fromIp(1), email: EMAIL })).toEqual({ allowed: true });
  });
});
