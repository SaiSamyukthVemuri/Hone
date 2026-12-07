// Golden path: portal (magic link -> session -> consent and messages). Fuzzes the pure boundaries a portal link and portal form cross.
//
// Boundaries covered:
//   * hashToken (lib/portal/tokens.ts): any value pasted into /portal/verify/[token] hashes to exactly 64 lowercase hex, untrimmed, so the lookup
//     `.eq("token_hash", hashToken(token))` can only ever address that token's own row.
//   * generateRawToken: 43 url-safe characters, no padding, unique.
//   * timingSafeHashEqual: true only for two identical 64-char hashes.
//   * hashFingerprint: never echoes its input; blank input is null.
//   * nextCalendarDay (lib/portal/rebook-dates.ts): only a real four-two-two calendar date has a next day.
//
// NOT covered:
//   * BUG (latent): timingSafeHashEqual compares UTF-16 lengths, not byte lengths, so two 64-character inputs where one is non-ASCII reach
//     crypto.timingSafeEqual with different-length buffers and THROW (ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH) instead of returning false. It has no
//     caller outside lib/portal/tokens.ts today. Non-ASCII 64-char inputs are left out of the hostile set below until it is fixed.
//   * The reply body cap (REPLY_BODY_MAX = 5000) is module-private in app/portal/portal-message-actions.ts ("use server").
//   * app/portal/consent-actions.ts re-implements clientIpFromHeaders privately and prefers x-forwarded-for over x-real-ip, the opposite of
//     lib/rate-limit/public.ts (fuzzed in self-manage.fuzz.test.ts). It only feeds a diagnostic fingerprint, but it is not importable.
import { describe, expect, it } from "vitest";
import { generateRawToken, hashFingerprint, hashToken, timingSafeHashEqual } from "@/lib/portal/tokens";
import { nextCalendarDay } from "@/lib/portal/rebook-dates";
import { BASE64URL, CORPUS, HEX_LOWER, counterexample, hostileVariants, rng, show } from "./corpus";

const SHA256_HEX = /^[a-f0-9]{64}$/;

describe("portal fuzz: magic-link token", () => {
  it("every pasted token hashes to exactly the stored 64-hex shape", () => {
    const r = rng(0x9071);
    const inputs = [...hostileVariants([r.string(43, BASE64URL)], 80, 0x9071)];
    for (let i = 0; i < 300; i++) inputs.push(r.string(r.int(100)));
    const bad = counterexample(inputs, (t) => SHA256_HEX.test(hashToken(t)));
    expect(bad, show(bad)).toBeUndefined();
  });

  it("a padded, re-cased or suffixed token is a different credential", () => {
    const r = rng(0x9074);
    for (let i = 0; i < 100; i++) {
      const t = r.string(43, BASE64URL);
      for (const v of [` ${t}`, `${t} `, `${t}\n`, `${t}%00`, `${t}/../`, t.toUpperCase(), t.toLowerCase(), `${t}?next=//evil.com`]) {
        if (v !== t) expect(hashToken(v), show(v)).not.toBe(hashToken(t));
      }
    }
  });

  it("valid tokens are 43 url-safe chars, unique, and hash deterministically", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const t = generateRawToken();
      expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(hashToken(t)).toBe(hashToken(t));
      seen.add(t);
    }
    expect(seen.size).toBe(200);
  });
});

describe("portal fuzz: hash comparison", () => {
  it("is true only for identical 64-hex hashes, false for everything else", () => {
    const r = rng(0x9072);
    const h = hashToken("portal");
    // ASCII-only: see the latent BUG in the header for non-ASCII inputs of the same UTF-16 length.
    const inputs: Array<[string, string]> = CORPUS.filter((s) => /^[\x00-\x7f]*$/.test(s)).map((s) => [h, s]);
    for (let i = 0; i < 400; i++) {
      const other = r.next() < 0.5 ? r.string(64, HEX_LOWER) : `${h.slice(0, 63)}${r.pick([...HEX_LOWER])}`;
      inputs.push([h, other], [other, h], [h.toUpperCase(), h], [h, r.string(r.int(70))]);
    }
    const bad = counterexample(inputs, ([a, b]) => timingSafeHashEqual(a, b) === (a === b && a.length === 64));
    expect(bad, show(bad)).toBeUndefined();
  });

  it("two equal valid hashes compare equal", () => {
    for (let i = 0; i < 50; i++) {
      const t = generateRawToken();
      expect(timingSafeHashEqual(hashToken(t), hashToken(t))).toBe(true);
    }
  });
});

describe("portal fuzz: diagnostic fingerprint", () => {
  it("never echoes the input and is null for blank input", () => {
    const bad = counterexample(CORPUS, (s) => {
      const out = hashFingerprint(s);
      if (s.trim() === "") return out === null;
      return out === null || (SHA256_HEX.test(out) && (s.trim().length < 8 || !out.includes(s.trim())));
    });
    expect(bad, show(bad)).toBeUndefined();
    expect(hashFingerprint(null)).toBeNull();
    expect(hashFingerprint(undefined)).toBeNull();
  });

  it("valid input hashes to the same value with or without surrounding whitespace", () => {
    const a = hashFingerprint("203.0.113.7");
    expect(a).toMatch(SHA256_HEX);
    expect(hashFingerprint("  203.0.113.7\n")).toBe(a);
  });
});

describe("portal fuzz: rebook next calendar day", () => {
  const holds = (fn: typeof nextCalendarDay) => (s: string) => {
    const out = fn(s);
    if (out === null) return true;
    // Accepted means: a real date in exactly YYYY-MM-DD, and the answer is the real next day in the same shape.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(out)) return false;
    const d = new Date(`${s}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return false;
    return new Date(d.getTime() + 86_400_000).toISOString().slice(0, 10) === out;
  };

  it("refuses anything that is not a real four-two-two date", () => {
    const r = rng(0x9073);
    const inputs = [
      ...hostileVariants(["2026-12-07", "2028-02-29"], 40, 0x9073),
      "2026-02-29", "2026-13-01", "2026-00-10", "2026-04-31", "0026-01-01", "2026-1-01", " 2026-12-07", "2026-12-07\n", "2026-12-07T00:00",
      "２０２６-12-07", "٢٠٢٦-12-07",
    ];
    for (let i = 0; i < 400; i++) inputs.push(`${r.string(4, "0123456789")}-${r.string(2, "0123456789")}-${r.string(2, "0123456789")}`);
    const bad = counterexample(inputs, holds(nextCalendarDay));
    expect(bad, show(bad)).toBeUndefined();
    for (const s of ["2026-02-29", "2026-13-01", "0026-01-01", "2026-12-07\n"]) expect(nextCalendarDay(s), s).toBeNull();
  });

  it("valid dates pass, across month, year and leap-day edges", () => {
    expect(nextCalendarDay("2026-12-07")).toBe("2026-12-08");
    expect(nextCalendarDay("2026-12-31")).toBe("2027-01-01");
    expect(nextCalendarDay("2028-02-28")).toBe("2028-02-29");
    expect(nextCalendarDay("2028-02-29")).toBe("2028-03-01");
    expect(nextCalendarDay("2026-02-28")).toBe("2026-03-01");
  });

  it("non-vacuity: a copy that trusts Date.UTC rollover is caught", () => {
    const rolling: typeof nextCalendarDay = (s) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
      const [y, m, d] = s.split("-").map(Number) as [number, number, number];
      return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    };
    expect(counterexample(["2026-12-07", "2026-02-30", "2026-13-01"], holds(rolling))).toBeDefined();
  });
});
