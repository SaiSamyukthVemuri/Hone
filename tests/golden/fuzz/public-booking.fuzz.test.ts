// Golden path: public-booking. Fuzzes the pure boundaries the public booking form crosses before any RPC.
//
// Boundaries covered:
//   * parseReferralSource (lib/booking/referral-source.ts): an answer is one of the canonical options (trimmed) or null for blank; anything else
//     THROWS, which publicBookAppointmentAction turns into one generic error so a prober cannot enumerate the option set.
//   * parseMarketingConsent (lib/booking/marketing-consent.ts): consent is true only for the literal checkbox values "true" / "on" (opt-in).
//   * horizonRangeInStudioTz / isWithinPublicBookingHorizon (lib/booking/horizon.ts): a hostile or drifted horizon setting falls back to the
//     3-month default, and the bookable window never widens past 12 months.
//   * formatClockLabel (lib/booking/tz.ts): only a real HH:MM is reformatted; anything else is returned untouched, never partially rendered.
//
// NOT covered: EMAIL_RE and trimmed()/nullable() in app/book/[slug]/actions.ts are module-private in a "use server" file, and the name cap is
// applied inline (CLIENT_NAME_MAX is pinned below). referral-source.ts and marketing-consent.ts are not matched by this path's `owners` in
// scripts/golden-paths.mjs, so a change to them does not select this path's lane (registry gap, reported, not edited here).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REFERRAL_SOURCE_OPTIONS, parseReferralSource } from "@/lib/booking/referral-source";
import { MARKETING_CONSENT_FIELD, parseMarketingConsent } from "@/lib/booking/marketing-consent";
import { horizonRangeInStudioTz, isWithinPublicBookingHorizon } from "@/lib/booking/horizon";
import { formatClockLabel } from "@/lib/booking/tz";
import { CLIENT_NAME_MAX } from "@/lib/clients/identity";
import { CORPUS, NON_STRINGS, counterexample, hostileVariants, rng, show } from "./corpus";

const VALUES = REFERRAL_SOURCE_OPTIONS.map((o) => o.value as string);

describe("public-booking fuzz: referral source", () => {
  const honoured = (fn: typeof parseReferralSource) => (raw: unknown) => {
    let out: string | null;
    try {
      out = fn(raw);
    } catch {
      // Refusal: allowed only for a non-blank string outside the option set, or a non-string.
      return typeof raw !== "string" ? raw !== null && raw !== undefined : raw.trim() !== "" && !VALUES.includes(raw.trim());
    }
    if (out === null) return raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "");
    return typeof raw === "string" && out === raw.trim() && VALUES.includes(out);
  };
  const inputs = (): unknown[] => [...hostileVariants(VALUES, 20, 0xb00), ...NON_STRINGS];

  it("returns an option or null, and throws for everything else", () => {
    const bad = counterexample(inputs(), honoured(parseReferralSource));
    expect(bad, show(bad)).toBeUndefined();
  });

  it("valid answers pass, trimmed", () => {
    for (const v of VALUES) {
      expect(parseReferralSource(v)).toBe(v);
      expect(parseReferralSource(` ${v}\n`)).toBe(v);
    }
    expect(parseReferralSource("")).toBeNull();
    expect(parseReferralSource(null)).toBeNull();
  });

  it("non-vacuity: a copy that stores free text is caught", () => {
    const freeText: typeof parseReferralSource = (raw) => (typeof raw === "string" && raw.trim() ? (raw.trim() as never) : null);
    expect(counterexample(inputs(), honoured(freeText))).toBeDefined();
  });
});

describe("public-booking fuzz: marketing consent", () => {
  it("is true only for the literal checkbox values", () => {
    const inputs: unknown[] = [...hostileVariants(["true", "on"], 30, 0xb01), ...NON_STRINGS, "TRUE", "On", "1", "yes", "checked", MARKETING_CONSENT_FIELD];
    const bad = counterexample(inputs, (v) => parseMarketingConsent(v as never) === (v === "true" || v === "on"));
    expect(bad, show(bad)).toBeUndefined();
  });

  it("valid checkbox values pass", () => {
    expect(parseMarketingConsent("true")).toBe(true);
    expect(parseMarketingConsent("on")).toBe(true);
    expect(parseMarketingConsent(null)).toBe(false);
  });
});

describe("public-booking fuzz: booking horizon", () => {
  const NOW = new Date("2026-12-07T15:00:00Z");
  const TZ = "America/Toronto";
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("a hostile horizon setting falls back to the 3-month default", () => {
    const fallback = horizonRangeInStudioTz(TZ, 3);
    const inputs: unknown[] = [...NON_STRINGS, 0, 13, 120, -3, 2.5, 1e9, "6", "12", ...CORPUS.slice(0, 30)];
    const bad = counterexample(inputs, (m) => {
      const out = horizonRangeInStudioTz(TZ, m as number);
      return out.minDateStr === fallback.minDateStr && out.maxDateStr === fallback.maxDateStr;
    });
    expect(bad, show(bad)).toBeUndefined();
  });

  it("never admits an instant before today or past the configured months", () => {
    const r = rng(0xb02);
    for (let i = 0; i < 400; i++) {
      const months = r.pick<unknown>([1, 3, 6, 12, ...NON_STRINGS, 13, -1]);
      const instant = new Date(NOW.getTime() + (r.int(800) - 400) * 86_400_000 + r.int(86_400_000));
      const { minDateStr, maxDateStr } = horizonRangeInStudioTz(TZ, months as number);
      const local = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
      expect(isWithinPublicBookingHorizon(instant, TZ, months as number), `${show(months)} ${instant.toISOString()}`).toBe(
        local >= minDateStr && local <= maxDateStr,
      );
      expect(maxDateStr <= "2027-12-15", show(months)).toBe(true);
    }
  });

  it("valid month settings still set the window", () => {
    expect(horizonRangeInStudioTz(TZ, 1)).toEqual({ minDateStr: "2026-12-07", maxDateStr: "2027-01-07" });
    expect(horizonRangeInStudioTz(TZ, 12).maxDateStr).toBe("2027-12-14");
    expect(isWithinPublicBookingHorizon(new Date("2026-12-08T15:00:00Z"), TZ, 1)).toBe(true);
    expect(isWithinPublicBookingHorizon(new Date("2026-12-06T15:00:00Z"), TZ, 1)).toBe(false);
  });
});

describe("public-booking fuzz: clock label and name cap", () => {
  it("only a real HH:MM is reformatted; anything else comes back untouched", () => {
    const r = rng(0xb03);
    const inputs = [...hostileVariants(["09:30", "13:05", "0:00"], 30, 0xb03), "24:00", "12:60", "-1:00", "1:5", "１:00"];
    for (let i = 0; i < 300; i++) inputs.push(r.string(1 + r.int(6), "0123456789: "));
    for (const fmt of ["12h", "24h"] as const) {
      const bad = counterexample(inputs, (s) => {
        const out = formatClockLabel(s, fmt);
        const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
        if (!m || Number(m[1]) > 23) return out === s;
        return fmt === "24h" ? /^\d{2}:\d{2}$/.test(out) : /^(1[0-2]|[1-9]):\d{2} (AM|PM)$/.test(out);
      });
      expect(bad, `${fmt} ${show(bad)}`).toBeUndefined();
    }
  });

  it("valid times format as expected, and the name cap is the shared 200", () => {
    expect(formatClockLabel("13:05", "12h")).toBe("1:05 PM");
    expect(formatClockLabel("0:00", "12h")).toBe("12:00 AM");
    expect(formatClockLabel("9:30", "24h")).toBe("09:30");
    expect(CLIENT_NAME_MAX).toBe(200);
  });
});
