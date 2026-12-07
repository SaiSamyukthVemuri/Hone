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
const { limitPractitionerSignInCode, limitPractitionerSignInLink } = await import("@/lib/rate-limit/public");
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
    expect(new Set(calls.map((c) => c.prefix)).size).toBe(4);
  });

  it("allows when the limiter backend is down, as every public limiter does", async () => {
    scenario.throws = true;
    expect(await limitPractitionerSignInCode({ headers: fromIp(1), email: EMAIL })).toEqual({ allowed: true });
  });
});

describe("practitioner sign-in link limiter", () => {
  it("refuses the 6th link request for one address within the hour across IPs", async () => {
    const results = [];
    for (let i = 1; i <= 6; i++) results.push(await limitPractitionerSignInLink({ headers: fromIp(i), email: EMAIL }));
    expect(results.slice(0, 5).every((r) => r.allowed)).toBe(true);
    expect(results[5].allowed).toBe(false);
  });

  it("refuses the 11th request from one IP across addresses", async () => {
    const results = [];
    for (let i = 1; i <= 11; i++) results.push(await limitPractitionerSignInLink({ headers: fromIp(1), email: `p${i}@example.com` }));
    expect(results[9].allowed).toBe(true);
    expect(results[10].allowed).toBe(false);
  });
});
