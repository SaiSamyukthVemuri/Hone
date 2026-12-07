import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

// HON-171: the client IP comes only from headers our host sets. A client can put
// anything in x-forwarded-for, so a spoofed value must never become the IP that
// keys a rate limit or a stored fingerprint.

const TRUSTED = "198.51.100.23";
const SPOOFED = "203.0.113.250";

const calls: Array<{ prefix: string; key: string }> = [];

vi.mock("@upstash/redis", () => ({
  Redis: class {
    constructor(_: unknown) {}
  },
}));

vi.mock("@upstash/ratelimit", () => {
  class Ratelimit {
    private readonly prefix: string;
    constructor(opts: { prefix: string }) {
      this.prefix = opts.prefix;
    }
    static slidingWindow() {
      return { kind: "slidingWindow" };
    }
    async limit(key: string) {
      calls.push({ prefix: this.prefix, key });
      return { success: true, reset: Date.now() + 60_000 };
    }
  }
  return { Ratelimit };
});

const SAVED: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) {
    SAVED[k] = process.env[k];
  }
  process.env.UPSTASH_REDIS_REST_URL = "https://example.invalid";
  process.env.UPSTASH_REDIS_REST_TOKEN = "token-not-real";
  calls.length = 0;
  vi.resetModules();
});

afterEach(() => {
  for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
});

async function load() {
  return await import("@/lib/rate-limit/public");
}

const hashed = (ip: string) =>
  createHash("sha256").update(ip).digest("hex").slice(0, 32);

describe("clientIpFromHeaders reads only host-set headers", () => {
  it("prefers x-vercel-forwarded-for over a spoofed x-forwarded-for", async () => {
    const { clientIpFromHeaders } = await load();
    const h = new Headers({
      "x-vercel-forwarded-for": TRUSTED,
      "x-forwarded-for": SPOOFED,
    });
    expect(clientIpFromHeaders(h)).toBe(TRUSTED);
  });

  it("falls back to x-real-ip, never to a spoofed x-forwarded-for", async () => {
    const { clientIpFromHeaders } = await load();
    const h = new Headers({ "x-real-ip": TRUSTED, "x-forwarded-for": SPOOFED });
    expect(clientIpFromHeaders(h)).toBe(TRUSTED);
  });

  it("x-vercel-forwarded-for wins over x-real-ip", async () => {
    const { clientIpFromHeaders } = await load();
    const h = new Headers({
      "x-vercel-forwarded-for": TRUSTED,
      "x-real-ip": "192.0.2.1",
    });
    expect(clientIpFromHeaders(h)).toBe(TRUSTED);
  });

  it("takes the first entry of a list and trims it", async () => {
    const { clientIpFromHeaders } = await load();
    const h = new Headers({ "x-vercel-forwarded-for": ` ${TRUSTED} , 10.0.0.1` });
    expect(clientIpFromHeaders(h)).toBe(TRUSTED);
  });

  it("returns null when only x-forwarded-for is present", async () => {
    const { clientIpFromHeaders } = await load();
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": SPOOFED }))).toBeNull();
  });

  it("returns null when no IP header is present", async () => {
    const { clientIpFromHeaders } = await load();
    expect(clientIpFromHeaders(new Headers())).toBeNull();
  });
});

describe("rate-limit keys use the trusted IP", () => {
  it("a spoofed x-forwarded-for does not move the portal IP bucket", async () => {
    const { limitPortalLinkIp } = await load();
    await limitPortalLinkIp(
      new Headers({ "x-vercel-forwarded-for": TRUSTED, "x-forwarded-for": SPOOFED }),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].key).toBe(hashed(TRUSTED));
  });

  it("the public slots key hashes the trusted IP, not the spoofed one", async () => {
    const { limitPublicSlots } = await load();
    await limitPublicSlots({
      headers: new Headers({ "x-vercel-forwarded-for": TRUSTED, "x-forwarded-for": SPOOFED }),
      slug: "studio",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].key).toBe(`${hashed(TRUSTED)}:studio`);
  });

  it("a request with no trusted header keys on the unknown_ip bucket", async () => {
    const { limitPublicSlots } = await load();
    await limitPublicSlots({
      headers: new Headers({ "x-forwarded-for": SPOOFED }),
      slug: "studio",
    });
    expect(calls[0].key).toBe(`${hashed("unknown_ip")}:studio`);
  });
});
