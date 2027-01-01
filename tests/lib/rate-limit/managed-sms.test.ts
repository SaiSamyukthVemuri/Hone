import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ limit: vi.fn(), window: vi.fn(), init: vi.fn() }));
vi.mock("@upstash/redis", () => ({ Redis: class {} }));
vi.mock("@upstash/ratelimit", () => ({
  Ratelimit: class {
    constructor(opts: { prefix: string }) { m.init(opts.prefix); }
    static slidingWindow = m.window;
    limit = m.limit;
  },
}));

const studio = "11111111-1111-4111-8111-111111111111";
const ip = "192.0.2.1";
const headers = new Headers({ "x-real-ip": ip });
const claim = { routeClass: "sms_number_submit", headers, token: studio, managedSms: true } as const;
const unavailable = { allowed: false, retryAfterSeconds: 60 };
const load = () => import("@/lib/rate-limit/public");
const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);

beforeEach(() => {
  vi.resetModules();
  for (const mock of Object.values(m)) mock.mockReset();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://synthetic.invalid");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "synthetic-only");
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  m.limit.mockResolvedValue({ success: true, reset: Date.now() + 10_000 });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("the managed US studio must have an affirmative rate decision", () => {
  it.each(["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"])("stops if %s is absent, leaving other routes alone", async (key) => {
    vi.stubEnv(key, undefined);
    const { limitTokenRoute } = await load();
    expect(await limitTokenRoute(claim)).toEqual(unavailable);
    expect(await limitTokenRoute({ routeClass: "sms_number_submit", headers, token: studio })).toEqual({ allowed: true });
    expect(await limitTokenRoute({ routeClass: "intake_save", headers, token: "fixture" })).toEqual({ allowed: true });
    expect(m.limit).not.toHaveBeenCalled();
  });

  it("denies missing IDs and uncertain backends, including timeout success and malformed replies", async () => {
    const { limitTokenRoute } = await load();
    expect(await limitTokenRoute({ ...claim, token: "" })).toEqual(unavailable);
    expect(m.limit).not.toHaveBeenCalled();
    m.init.mockImplementationOnce(() => { throw new Error("unavailable"); });
    expect(await limitTokenRoute(claim)).toEqual(unavailable);
    m.limit.mockRejectedValueOnce(new Error(studio))
      .mockResolvedValueOnce({ success: true, reason: "timeout", reset: Date.now() + 10_000 })
      .mockResolvedValueOnce({ success: "true", reset: Date.now() + 10_000 })
      .mockResolvedValueOnce({ success: true, reset: Number.NaN })
      .mockResolvedValueOnce(undefined);
    for (let i = 0; i < 5; i++) expect(await limitTokenRoute(claim)).toEqual(unavailable);
    expect(await limitTokenRoute(claim)).toEqual({ allowed: true });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(studio);
  });

  it.each([
    ["sms_number_refresh", 20], ["sms_number_submit", 5], ["sms_answer_check", 1],
  ] as const)("uses one %s budget per studio across owners and IPs", async (routeClass, count) => {
    const { limitTokenRoute } = await load();
    const args = { ...claim, routeClass };
    const other = "22222222-2222-4222-8222-222222222222";
    expect(await limitTokenRoute(args)).toEqual({ allowed: true });
    m.limit.mockResolvedValueOnce({ success: false, reset: Date.now() + 90_000 });
    expect(await limitTokenRoute({ ...args, headers: new Headers({ "x-real-ip": "203.0.113.8" }) }))
      .toEqual({ allowed: false, retryAfterSeconds: expect.any(Number) });
    expect(await limitTokenRoute({ ...args, token: other })).toEqual({ allowed: true });
    expect(await limitTokenRoute({ routeClass, headers, token: studio })).toEqual({ allowed: true });
    expect(m.init).toHaveBeenCalledExactlyOnceWith("rl:" + routeClass);
    expect(m.window).toHaveBeenCalledExactlyOnceWith(count, "10 m");
    expect(m.limit.mock.calls).toEqual([
      ["managed:" + hash(studio)], ["managed:" + hash(studio)], ["managed:" + hash(other)], [hash(studio) + ":" + hash(ip)],
    ]);
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(studio);
  });
});
