import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

// The short-link page mocks its limiter, so this file proves what the real one is
// keyed on: Upstash is mocked to make the configured path reachable, and the key
// handed to the limiter is captured.

const IP_A = "203.0.113.10";
const IP_B = "198.51.100.20";
const hashed = (ip: string) => createHash("sha256").update(ip).digest("hex").slice(0, 32);

const calls: { prefix: string; key: string }[] = [];
const windows: { limit: number; window: string }[] = [];
const used = new Map<string, number>();

vi.mock("@upstash/redis", () => ({
  Redis: class {
    constructor(_: unknown) {}
  },
}));

vi.mock("@upstash/ratelimit", () => {
  class Ratelimit {
    private readonly prefix: string;
    private readonly max: number;
    constructor(opts: { prefix: string; limiter: { limit: number } }) {
      this.prefix = opts.prefix;
      this.max = opts.limiter.limit;
    }
    static slidingWindow(limit: number, window: string) {
      windows.push({ limit, window });
      return { limit };
    }
    async limit(key: string) {
      calls.push({ prefix: this.prefix, key });
      const n = (used.get(key) ?? 0) + 1;
      used.set(key, n);
      return { success: n <= this.max, reset: Date.now() + 60_000 };
    }
  }
  return { Ratelimit };
});

const ENV = ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  process.env.UPSTASH_REDIS_REST_URL = "https://example.invalid";
  process.env.UPSTASH_REDIS_REST_TOKEN = "token-not-real";
  calls.length = 0;
  windows.length = 0;
  used.clear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const from = (ip: string) => new Headers({ "x-real-ip": ip });

describe("the short-link resolve limiter", () => {
  it("is keyed on the hashed client IP alone, in its own namespace", async () => {
    const { limitShortLinkResolve, SHORT_LINK_RESOLVE_LIMIT } = await import("@/lib/rate-limit/public");
    await limitShortLinkResolve(from(IP_A));
    expect(calls).toEqual([{ prefix: "rl:short_link_resolve", key: hashed(IP_A) }]);
    expect(windows).toEqual([{ limit: SHORT_LINK_RESOLVE_LIMIT.limit, window: SHORT_LINK_RESOLVE_LIMIT.window }]);
  });

  it("refuses one IP past its limit while another IP is still allowed", async () => {
    const { limitShortLinkResolve, SHORT_LINK_RESOLVE_LIMIT } = await import("@/lib/rate-limit/public");
    for (let i = 0; i < SHORT_LINK_RESOLVE_LIMIT.limit; i += 1) {
      expect((await limitShortLinkResolve(from(IP_A))).allowed).toBe(true);
    }
    expect((await limitShortLinkResolve(from(IP_A))).allowed).toBe(false);
    expect((await limitShortLinkResolve(from(IP_B))).allowed).toBe(true);
  });
});
