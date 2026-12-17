// Golden path: self-manage (cancel / reschedule / manage from the emailed link). Fuzzes the pure boundaries a token link and the cancel form
// cross before any database read.
//
// Boundaries covered:
//   * hashAppointmentToken / generateAppointmentToken (lib/booking/appointment-token.ts): any URL segment hashes to exactly the 64-lowercase-hex
//     shape the 0090 CHECK enforces, untrimmed, so no input can address a stored hash other than its own.
//   * verifyCancellationToken (lib/booking/tokens.ts, the legacy signed token): only a token this server signed, unexpired, yields an appointment id.
//   * isCancellationReasonValue (lib/booking/cancellation-reasons.ts): the reason is exactly one of the seven machine values or refused.
//   * clientIpFromHeaders (lib/rate-limit/public.ts): x-real-ip, set by the platform, always wins over a client-supplied x-forwarded-for.
//
// NOT covered: the note length cap is enforced inline in publicCancelAppointmentAction (a "use server" action that needs the admin client); only
// its constant is importable. See the fuzz of CANCELLATION_NOTE_MAX_LENGTH below for what can be pinned without an app change.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateAppointmentToken, hashAppointmentToken } from "@/lib/booking/appointment-token";
import { generateCancellationToken, verifyCancellationToken } from "@/lib/booking/tokens";
import {
  CANCELLATION_NOTE_MAX_LENGTH,
  CANCELLATION_REASONS,
  getCancellationReasonLabel,
  isCancellationReasonValue,
} from "@/lib/booking/cancellation-reasons";
import { clientIpFromHeaders } from "@/lib/rate-limit/public";
import { BASE64URL, CORPUS, NON_STRINGS, counterexample, hostileVariants, rng, show } from "./corpus";

const NOW = new Date("2026-12-07T12:00:00Z");
const SHA256_HEX = /^[a-f0-9]{64}$/;

describe("self-manage fuzz: appointment token hash", () => {
  it("every token, however hostile, hashes to exactly the stored 64-hex shape", () => {
    const r = rng(0x5e1);
    const inputs = [...CORPUS, ...Array.from({ length: 300 }, () => r.string(r.int(80)))];
    const bad = counterexample(inputs, (t) => SHA256_HEX.test(hashAppointmentToken(t)));
    expect(bad, show(bad)).toBeUndefined();
  });

  it("does not trim or normalise: a padded or altered token is a different credential", () => {
    const r = rng(0x5e2);
    for (let i = 0; i < 200; i++) {
      const t = r.string(32, BASE64URL);
      for (const v of hostileVariants([t], 3, i).slice(-3)) {
        if (v !== t) expect(hashAppointmentToken(v), show(v)).not.toBe(hashAppointmentToken(t));
      }
      expect(hashAppointmentToken(` ${t}`)).not.toBe(hashAppointmentToken(t));
      expect(hashAppointmentToken(`${t}\n`)).not.toBe(hashAppointmentToken(t));
    }
  });

  it("valid tokens are 32 url-safe chars and hash deterministically", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const t = generateAppointmentToken();
      expect(t).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(hashAppointmentToken(t)).toBe(hashAppointmentToken(t));
      seen.add(t);
    }
    expect(seen.size).toBe(200);
    // A known vector pins the algorithm (sha256 hex, utf8).
    expect(hashAppointmentToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("self-manage fuzz: legacy signed cancellation token", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "fuzz-secret-0123456789abcdef0123456789");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  const future = new Date(NOW.getTime() + 3_600_000);

  it("refuses every hostile or tampered token with the specific error", () => {
    const valid = generateCancellationToken("appt-1", future);
    const [payload, sig] = valid.split(".") as [string, string];
    const r = rng(0x5e3);
    const inputs = [...hostileVariants([valid, payload, sig], 40, 0x5e3)];
    for (let i = 0; i < 200; i++) inputs.push(`${r.string(r.int(60), BASE64URL)}.${r.string(43, BASE64URL)}`);
    for (const t of inputs) {
      if (t === valid) continue;
      const out = verifyCancellationToken(t);
      expect(out.ok, show(t)).toBe(false);
      if (!out.ok && t.split(".").length !== 2) expect(out.error, show(t)).toBe("malformed");
    }
    // Re-signing a forged payload without the secret is a bad signature, never "ok".
    const forged = Buffer.from(JSON.stringify({ appointment_id: "' OR 1=1--", expires_at: future.toISOString() })).toString("base64url");
    expect(verifyCancellationToken(`${forged}.${sig}`)).toEqual({ ok: false, error: "bad_signature" });
  });

  it("an expired token is refused as expired, and no secret means nothing verifies", () => {
    const old = generateCancellationToken("appt-1", new Date(NOW.getTime() - 1));
    expect(verifyCancellationToken(old)).toEqual({ ok: false, error: "expired" });
    const valid = generateCancellationToken("appt-1", future);
    vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "");
    expect(verifyCancellationToken(valid)).toEqual({ ok: false, error: "malformed" });
  });

  it("valid tokens round-trip the appointment id byte for byte, including hostile ids", () => {
    for (const id of ["9d2c6c3e-0f7e-4f55-9b0a-6a9a2d1f0c11", ...CORPUS.filter((s) => s.length < 2000)]) {
      const out = verifyCancellationToken(generateCancellationToken(id, future));
      expect(out.ok && out.appointment_id === id, show(id)).toBe(true);
    }
  });
});

describe("self-manage fuzz: cancellation reason and note", () => {
  const values = CANCELLATION_REASONS.map((r) => r.value as string);

  it("refuses every value that is not exactly one of the seven", () => {
    const inputs: unknown[] = [...hostileVariants(values, 30, 0x5e4), ...NON_STRINGS];
    const bad = counterexample(inputs, (v) => isCancellationReasonValue(v as string) === values.includes(v as string));
    expect(bad, show(bad)).toBeUndefined();
  });

  it("valid reasons pass and map to their own label", () => {
    for (const entry of CANCELLATION_REASONS) {
      expect(isCancellationReasonValue(entry.value)).toBe(true);
      expect(getCancellationReasonLabel(entry.value)).toBe(entry.label);
    }
    expect(isCancellationReasonValue(null)).toBe(false);
    expect(isCancellationReasonValue("")).toBe(false);
  });

  it("the note cap is the 1000 the form and audit row are built for", () => {
    // The cap is applied inline in the cancel action (`rawNote.length > CANCELLATION_NOTE_MAX_LENGTH`); pin the bound it uses.
    expect(CANCELLATION_NOTE_MAX_LENGTH).toBe(1000);
  });
});

describe("self-manage fuzz: client IP for rate limiting", () => {
  // Headers rejects CR, LF, NUL and anything above U+00FF, and trims; build values from a Latin-1 alphabet so every input is one a request can carry.
  const HEADER_SAFE = "0123456789abcdef.:,; -_/[]%'\"=()<>` ÿ";
  const ipLike = (r: ReturnType<typeof rng>) =>
    r.pick([`${r.int(256)}.${r.int(256)}.${r.int(256)}.${r.int(256)}`, "::1", "2001:db8::1", r.string(1 + r.int(20), HEADER_SAFE)]);

  it("a non-blank x-real-ip wins over any x-forwarded-for", () => {
    const r = rng(0x5e5);
    for (let i = 0; i < 500; i++) {
      const real = ipLike(r);
      const xff = Array.from({ length: 1 + r.int(4) }, () => ipLike(r)).join(r.pick([",", ", ", " ,"]));
      const h = new Headers({ "x-real-ip": real, "x-forwarded-for": xff });
      const expected = h.get("x-real-ip")!.trim();
      if (!expected) continue;
      expect(clientIpFromHeaders(h), `${show(real)} ${show(xff)}`).toBe(expected);
    }
  });

  it("without x-real-ip, only the first forwarded hop is used", () => {
    const r = rng(0x5e6);
    for (let i = 0; i < 500; i++) {
      const hops = Array.from({ length: 1 + r.int(4) }, () => ipLike(r));
      const h = new Headers({ "x-forwarded-for": hops.join(",") });
      const first = h.get("x-forwarded-for")!.split(",")[0]!.trim();
      expect(clientIpFromHeaders(h), show(hops)).toBe(first || "unknown_ip");
    }
  });

  it("valid platform headers pass through, and no header is one shared bucket", () => {
    expect(clientIpFromHeaders(new Headers({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1, 203.0.113.7" }))).toBe("203.0.113.7");
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" }))).toBe("198.51.100.1");
    expect(clientIpFromHeaders(new Headers())).toBe("unknown_ip");
    expect(clientIpFromHeaders(new Headers({ "x-real-ip": "   " }))).toBe("unknown_ip");
  });

  it("non-vacuity: a copy that trusts x-forwarded-for first is caught", () => {
    const xffFirst = (h: Headers) => h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || "unknown_ip";
    const r = rng(0x5e7);
    const inputs = Array.from({ length: 50 }, () => new Headers({ "x-real-ip": "203.0.113.7", "x-forwarded-for": ipLike(r) }));
    const holds = (fn: (h: Headers) => string) => (h: Headers) => fn(h) === "203.0.113.7";
    expect(counterexample(inputs, holds(clientIpFromHeaders))).toBeUndefined();
    expect(counterexample(inputs, holds(xffFirst))).toBeDefined();
  });
});
