// Golden path: billing (save a card, charge, record and refund a visit). Fuzzes the pure boundaries money and charge reasons cross before
// Stripe or the database sees them.
//
// Boundaries covered:
//   * isChargeReasonAllowedInLive / parseManualFeeLiveStudios (lib/billing/live-charge-reason-allowlist.ts): in live mode an unknown charge reason
//     is refused for every studio, a no-show fee only for a studio listed by exact UUID, and a hostile env value cannot list one.
//   * parseCadAmountToCents / centsToAmountInputValue (lib/billing/cad-amount.ts): a typed amount becomes exact integer cents at or under the
//     ceiling, or is refused; ASCII digits only, no sign, no exponent, no sub-cent.
//   * parsePercentTextToBp / computePercentFee (lib/billing/manual-fee-percent.ts): a percentage is 0.01..100 in basis points, and the fee is
//     exact integer half-up arithmetic, refused at or above the manual-fee ceiling.
//
// NOT covered: isChargeReasonAllowedInLive returns true for "late_cancellation_fee" for every studio (live-charge-reason-allowlist.ts, #1526),
// while the docs say manual fees are held in live mode. audit-2026-12-07 billing records this as a FLAG for a product decision, so this suite
// neither pins nor refuses that one reason. Every other reason is asserted.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LATE_CANCEL_FEE_LIVE_STUDIOS_ENV,
  NO_SHOW_FEE_LIVE_STUDIOS_ENV,
  isChargeReasonAllowedInLive,
  liveChargeReasonBlockMessage,
  parseManualFeeLiveStudios,
} from "@/lib/billing/live-charge-reason-allowlist";
import { centsToAmountInputValue, parseCadAmountToCents } from "@/lib/billing/cad-amount";
import { computePercentFee, parsePercentTextToBp, roundHalfUpPercentCents } from "@/lib/billing/manual-fee-percent";
import { MANUAL_FEE_AMOUNT_CEILING_CENTS } from "@/lib/billing/manual-fee-types";
import { CORPUS, NON_STRINGS, counterexample, hostileVariants, rng, show } from "./corpus";

const STUDIO = "6b1f9c2e-3d4a-4e5b-8c7d-9e0f1a2b3c4d";
const OTHER = "0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d";
const LATE = "late_cancellation_fee";

describe("billing fuzz: live charge reason allowlist", () => {
  beforeEach(() => {
    vi.stubEnv(NO_SHOW_FEE_LIVE_STUDIOS_ENV, "");
    vi.stubEnv(LATE_CANCEL_FEE_LIVE_STUDIOS_ENV, "");
  });
  afterEach(() => vi.unstubAllEnvs());

  const reasons = () => [...hostileVariants(["session_payment", "no_show_fee", LATE], 40, 0xb11), "SESSION_PAYMENT", "session_payment ", "no_show_fee\u0000"];
  const studios: Array<string | null | undefined> = [STUDIO, OTHER, null, undefined, "", "' OR 1=1--", STUDIO.toUpperCase(), ` ${STUDIO} `];

  // The promise, with the one product-flagged reason set aside: unknown reasons are refused for any studio, and no_show_fee only for a listed one.
  const honoured = (fn: typeof isChargeReasonAllowedInLive, listed: ReadonlySet<string>) => ([reason, studio]: [string, string | null | undefined]) => {
    if (reason === LATE) return true;
    const out = fn(reason, studio);
    if (reason === "session_payment") return out === true;
    if (reason === "no_show_fee") return out === (typeof studio === "string" && listed.has(studio.trim().toLowerCase()));
    return out === false;
  };
  const pairs = () => reasons().flatMap((reason) => studios.map((s) => [reason, s] as [string, string | null | undefined]));

  it("refuses every unknown reason for every studio, with no studio listed", () => {
    const bad = counterexample(pairs(), honoured(isChargeReasonAllowedInLive, new Set()));
    expect(bad, show(bad)).toBeUndefined();
  });

  it("a hostile live-studio list admits nothing that is not an exact studio UUID", () => {
    const raw = [`' OR 1=1--,${STUDIO.slice(0, -1)},%,_,${STUDIO}x`, `*`, `${OTHER.replace(/-/g, "")}`, `or=(id.eq.${STUDIO})`, ...CORPUS].join(",");
    vi.stubEnv(NO_SHOW_FEE_LIVE_STUDIOS_ENV, raw);
    expect([...parseManualFeeLiveStudios(raw)]).toEqual([]);
    const bad = counterexample(pairs(), honoured(isChargeReasonAllowedInLive, new Set()));
    expect(bad, show(bad)).toBeUndefined();
  });

  it("valid reasons and a listed studio still pass", () => {
    vi.stubEnv(NO_SHOW_FEE_LIVE_STUDIOS_ENV, ` ${STUDIO.toUpperCase()} , junk`);
    expect(isChargeReasonAllowedInLive("session_payment", null)).toBe(true);
    expect(isChargeReasonAllowedInLive("no_show_fee", STUDIO)).toBe(true);
    expect(isChargeReasonAllowedInLive("no_show_fee", OTHER)).toBe(false);
    expect(liveChargeReasonBlockMessage("session_payment", true, STUDIO)).toBeNull();
    expect(liveChargeReasonBlockMessage("' OR 1=1--", false, STUDIO)).toBeNull();
    expect(liveChargeReasonBlockMessage("' OR 1=1--", true, STUDIO)).not.toBeNull();
    const bad = counterexample(pairs(), honoured(isChargeReasonAllowedInLive, new Set([STUDIO])));
    expect(bad, show(bad)).toBeUndefined();
  });

  it("non-vacuity: a copy that allows any fee-looking reason is caught", () => {
    const loose: typeof isChargeReasonAllowedInLive = (reason, studio) => reason.trim().toLowerCase().endsWith("_fee") || isChargeReasonAllowedInLive(reason, studio);
    expect(counterexample(pairs(), honoured(loose, new Set()))).toBeDefined();
  });
});

describe("billing fuzz: typed CAD amount", () => {
  const CEILING = 500_000;

  const honoured = (fn: typeof parseCadAmountToCents) => (raw: string) => {
    const out = fn(raw, CEILING);
    if (!out.ok) return true;
    const t = raw.trim();
    // Accepted means: ASCII digits with optional $ and thousands commas and at most two decimals, and the cents are exact.
    if (!/^\$?[0-9,]+(\.[0-9]{1,2})?$/.test(t) || t.length > 32) return false;
    const [whole, frac = ""] = t.replace(/^\$/, "").replace(/,/g, "").split(".") as [string, string?];
    const exact = BigInt(whole) * 100n + BigInt((frac ?? "").padEnd(2, "0") || "0");
    return Number.isSafeInteger(out.cents) && out.cents >= 0 && out.cents <= CEILING && BigInt(out.cents) === exact;
  };

  const inputs = () => {
    const r = rng(0xb12);
    const out = [
      ...hostileVariants(["120.00", "$1,234.56", "0.5"], 40, 0xb12),
      "-1", "-0.01", "1e3", "0x10", "1.234", "1,23", "12,3456", "１２", "١٢", "Infinity", "NaN", "1_000", "+5", ".5", "5.",
      "9".repeat(33), "5000.01", "$5,000.01", "１２０",
    ];
    for (let i = 0; i < 400; i++) out.push(r.string(1 + r.int(14), "0123456789.,$ -e+"));
    return out;
  };

  it("accepts only exact non-negative cents at or under the ceiling", () => {
    const bad = counterexample(inputs(), honoured(parseCadAmountToCents));
    expect(bad, show(bad)).toBeUndefined();
    expect(parseCadAmountToCents("5000.01", CEILING)).toEqual({ ok: false, reason: "above_ceiling" });
    expect(parseCadAmountToCents("  ", CEILING)).toEqual({ ok: false, reason: "blank" });
    expect(parseCadAmountToCents("9".repeat(33), CEILING)).toEqual({ ok: false, reason: "malformed" });
  });

  it("valid amounts pass, and every prefilled value round-trips exactly", () => {
    expect(parseCadAmountToCents("120", CEILING)).toEqual({ ok: true, cents: 12000 });
    expect(parseCadAmountToCents("$1,234.5", CEILING)).toEqual({ ok: true, cents: 123450 });
    expect(parseCadAmountToCents(" 0.05 ", CEILING)).toEqual({ ok: true, cents: 5 });
    expect(parseCadAmountToCents("5000.00", CEILING)).toEqual({ ok: true, cents: CEILING });
    const r = rng(0xb13);
    for (let i = 0; i < 500; i++) {
      const c = 1 + r.int(CEILING);
      expect(parseCadAmountToCents(centsToAmountInputValue(c), CEILING), String(c)).toEqual({ ok: true, cents: c });
    }
  });

  it("non-vacuity: a parseFloat-based copy is caught", () => {
    const floaty: typeof parseCadAmountToCents = (raw) => {
      const n = Number.parseFloat(raw.replace(/[$,]/g, ""));
      return Number.isFinite(n) ? { ok: true, cents: Math.round(n * 100) } : { ok: false, reason: "malformed" };
    };
    expect(counterexample(inputs(), honoured(floaty))).toBeDefined();
  });
});

describe("billing fuzz: percentage fee", () => {
  it("parses only 0.01..100 percent into basis points", () => {
    const r = rng(0xb14);
    const inputs = [...hostileVariants(["75", "12.5%", "100"], 40, 0xb14), "100.01", "0", "0.00", "-5", "1e2", "５０", "50 %%", "050"];
    for (let i = 0; i < 300; i++) inputs.push(r.string(1 + r.int(7), "0123456789.%- "));
    const bad = counterexample(inputs, (s) => {
      const bp = parsePercentTextToBp(s);
      return bp === null || (Number.isInteger(bp) && bp >= 1 && bp <= 10_000);
    });
    expect(bad, show(bad)).toBeUndefined();
  });

  it("valid percentages pass", () => {
    expect(parsePercentTextToBp("75")).toBe(7500);
    expect(parsePercentTextToBp(" 12.5% ")).toBe(1250);
    expect(parsePercentTextToBp("0.01")).toBe(1);
    expect(parsePercentTextToBp("100")).toBe(10_000);
  });

  it("the fee is exact half-up integer arithmetic, refused at or above the ceiling, for any basis", () => {
    const r = rng(0xb15);
    const inputs: Array<[unknown, unknown]> = NON_STRINGS.flatMap((v) => [[v, 5000], [12000, v]] as Array<[unknown, unknown]>);
    for (let i = 0; i < 600; i++) inputs.push([r.int(2_000_000), 1 + r.int(10_000)]);
    const bad = counterexample(inputs, ([basis, bp]) => {
      const out = computePercentFee(basis, bp);
      if (!out.ok) return true;
      const exact = (BigInt(basis as number) * BigInt(bp as number) + 5000n) / 10000n;
      return BigInt(out.amountCents) === exact && out.amountCents > 0 && out.amountCents < MANUAL_FEE_AMOUNT_CEILING_CENTS;
    });
    expect(bad, show(bad)).toBeUndefined();
    expect(computePercentFee(12000, 7500)).toEqual({ ok: true, amountCents: 9000, basisCents: 12000, percentBp: 7500 });
    expect(roundHalfUpPercentCents(1, 5000)).toBe(1);
  });
});
