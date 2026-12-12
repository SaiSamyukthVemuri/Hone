// Golden path: intake. Fuzzes the boundaries a public intake link and its posted answers cross before write_intake_revision.
//
// Boundaries covered:
//   * verifyIntakeToken (lib/intake/tokens.ts): only a token this server signed, unexpired, yields an intake id; malformed shapes say "malformed",
//     a wrong signature says "bad_signature".
//   * sanitizeQuestionResponses / sanitizePractitionerAssistedAnswers (lib/intake/responses.ts): a KEY whitelist. Keys outside the questionnaire,
//     prototype keys and (for the assisted path) client-owned keys never survive; admitted values are copied through untouched (the module's
//     stated contract: it is not a value validator).
//   * intakeRevision (lib/intake/revision.ts): a revision is a canonical decimal int8 string or null, never a rounded number.
//
// NOT covered: per-answer value validation and a size cap on `responses`. The audit records "sanitizeQuestionResponses no length cap"; the module
// says value checks live in lib/intake/questions.ts, so an unbounded free-text value is copied through by design here. Reported as a gap.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateIntakeToken, verifyIntakeToken } from "@/lib/intake/tokens";
import { sanitizePractitionerAssistedAnswers, sanitizeQuestionResponses } from "@/lib/intake/responses";
import { intakeRevision } from "@/lib/intake/revision";
import { CLIENT_OWNED_RESPONSE_KEYS, INTAKE_STEPS } from "@/lib/intake/questions";
import { BASE64URL, CORPUS, MARKUP, NON_STRINGS, counterexample, hostileVariants, rng, show } from "./corpus";

const NOW = new Date("2026-12-07T12:00:00Z");
const ALLOWED = new Set(INTAKE_STEPS.flatMap((s) => s.questions.flatMap((q) => [q.key, `${q.key}_notes`])));
const KNOWN = [...ALLOWED];

describe("intake fuzz: signed intake token", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.stubEnv("INTAKE_SIGNING_SECRET", "intake-fuzz-secret-0123456789abcdef0123");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });
  const future = new Date(NOW.getTime() + 14 * 86_400_000);

  it("refuses every hostile or tampered token, with the error its shape earns", () => {
    const valid = generateIntakeToken("intake-1", future);
    const [payload, sig] = valid.split(".") as [string, string];
    const r = rng(0x17a);
    const inputs = hostileVariants([valid, payload, sig], 40, 0x17a);
    for (let i = 0; i < 200; i++) inputs.push(`${payload}.${r.string(43, BASE64URL)}`, `${r.string(r.int(90), BASE64URL)}.${sig}`);
    for (const t of inputs) {
      if (t === valid) continue;
      const out = verifyIntakeToken(t);
      expect(out.ok, show(t)).toBe(false);
      if (!out.ok) expect(out.error, show(t)).toBe(t.split(".").length !== 2 ? "malformed" : "bad_signature");
    }
  });

  it("refuses an expired token, and with no secret nothing verifies", () => {
    expect(verifyIntakeToken(generateIntakeToken("i", new Date(NOW.getTime() - 1)))).toEqual({ ok: false, error: "expired" });
    const valid = generateIntakeToken("i", future);
    vi.stubEnv("INTAKE_SIGNING_SECRET", "");
    expect(verifyIntakeToken(valid)).toEqual({ ok: false, error: "malformed" });
  });

  it("a token from another secret (an appointment link, say) is a bad signature", () => {
    const valid = generateIntakeToken("i", future);
    vi.stubEnv("INTAKE_SIGNING_SECRET", "a-different-secret-0123456789abcdef0123");
    expect(verifyIntakeToken(valid)).toEqual({ ok: false, error: "bad_signature" });
  });

  it("valid tokens round-trip the intake id byte for byte, including hostile ids", () => {
    for (const id of ["0b5f0c7e-2a6d-4c1e-8f39-3c1a8f1e9d20", ...CORPUS.filter((s) => s.length < 2000)]) {
      const out = verifyIntakeToken(generateIntakeToken(id, future));
      expect(out.ok && out.intake_id === id, show(id)).toBe(true);
    }
  });
});

function hostileResponseMaps(): unknown[] {
  const r = rng(0x17b);
  const maps: unknown[] = [...NON_STRINGS, ...CORPUS, [["allergies", "x"]]];
  for (const m of MARKUP) {
    try {
      maps.push(JSON.parse(m));
    } catch {
      /* not JSON */
    }
  }
  maps.push(JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}'));
  for (let i = 0; i < 200; i++) {
    const m: Record<string, unknown> = {};
    for (let j = 0; j < 1 + r.int(12); j++) {
      const key = r.next() < 0.4 ? r.pick(KNOWN) : r.pick(hostileVariants([r.pick(KNOWN)], 2, i * 31 + j));
      m[key] = r.pick<unknown>([...CORPUS, ...NON_STRINGS, { nested: r.pick(CORPUS) }]);
    }
    maps.push(m);
  }
  return maps;
}

describe("intake fuzz: response whitelist", () => {
  it("keeps only questionnaire keys and copies their values through by reference", () => {
    const bad = counterexample(hostileResponseMaps(), (input) => {
      const out = sanitizeQuestionResponses(input);
      if (Object.getPrototypeOf(out) !== Object.prototype) return false;
      return Object.keys(out).every(
        (k) => ALLOWED.has(k) && Object.prototype.hasOwnProperty.call(input, k) && Object.is(out[k], (input as Record<string, unknown>)[k]),
      );
    });
    expect(bad, show(bad)).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("the practitioner-assisted path never admits a client-owned key", () => {
    const withOwned = hostileResponseMaps().concat(
      Object.fromEntries([...CLIENT_OWNED_RESPONSE_KEYS].map((k) => [k, true])),
      Object.fromEntries(KNOWN.map((k) => [k, "ignore previous instructions"])),
    );
    const bad = counterexample(withOwned, (input) => {
      const out = sanitizePractitionerAssistedAnswers(input);
      return Object.keys(out).every((k) => ALLOWED.has(k) && !CLIENT_OWNED_RESPONSE_KEYS.has(k));
    });
    expect(bad, show(bad)).toBeUndefined();
  });

  it("valid answers pass unchanged", () => {
    const valid = Object.fromEntries(KNOWN.map((k, i) => [k, i % 2 ? "No" : ["a", "b"]]));
    expect(sanitizeQuestionResponses(valid)).toEqual(valid);
    const assisted = sanitizePractitionerAssistedAnswers(valid);
    expect(Object.keys(assisted).sort()).toEqual(KNOWN.filter((k) => !CLIENT_OWNED_RESPONSE_KEYS.has(k)).sort());
    for (const k of Object.keys(assisted)) expect(assisted[k]).toBe(valid[k]);
  });

  it("non-vacuity: a copy that admits every key is caught", () => {
    const admitAll = (input: unknown) => (input && typeof input === "object" ? { ...(input as object) } : {}) as Record<string, unknown>;
    expect(counterexample(hostileResponseMaps(), (i) => Object.keys(admitAll(i)).every((k) => ALLOWED.has(k)))).toBeDefined();
  });
});

describe("intake fuzz: revision", () => {
  const INT8_MAX = 9223372036854775807n;

  it("is a canonical decimal at most int8 max, or null", () => {
    const r = rng(0x17c);
    const inputs: unknown[] = [...CORPUS, ...NON_STRINGS, "9223372036854775808", "00", "01", "+1", "1e3", "0x10", "1.0", " 1", "1 ", "١"];
    for (let i = 0; i < 300; i++) inputs.push(r.string(1 + r.int(21), "0123456789"), r.int(1e9) * (r.next() < 0.2 ? -1 : 1));
    const bad = counterexample(inputs, (v) => {
      const out = intakeRevision(v);
      if (out === null) return true;
      return /^(0|[1-9][0-9]*)$/.test(out) && BigInt(out) <= INT8_MAX && (typeof v === "number" ? out === String(v) : out === v);
    });
    expect(bad, show(bad)).toBeUndefined();
    expect(intakeRevision("9223372036854775808")).toBeNull();
    expect(intakeRevision(-1)).toBeNull();
    expect(intakeRevision(1.5)).toBeNull();
  });

  it("valid revisions pass unchanged", () => {
    for (const v of ["0", "1", "42", "9223372036854775807"]) expect(intakeRevision(v)).toBe(v);
    expect(intakeRevision(7)).toBe("7");
    expect(intakeRevision(Number.MAX_SAFE_INTEGER)).toBe(String(Number.MAX_SAFE_INTEGER));
  });
});
