export type TaxPricingMode = "exclusive" | "inclusive";

export type RateMilliPct = number;

export const RATE_MILLI_PCT_MIN = 1;
export const RATE_MILLI_PCT_MAX = 30_000;
const WHOLE = 100_000n;

export type TaxableItem =
  | { kind: "service"; serviceId: string }
  | { kind: "late_cancellation_fee" }
  | { kind: "no_show_fee" };

export type ConfiguredTax = {
  studioTaxId: string;
  name: string;
  rateMilliPct: RateMilliPct;
  registrationNumber: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  position: number;
  appliesTo: readonly TaxableItem[];
};

export type TaxLineInput = {
  studioTaxId: string;
  name: string;
  rateMilliPct: RateMilliPct;
  registrationNumber: string | null;
};

export type SaleTaxLine = TaxLineInput & {
  taxableCents: number;
  taxCents: number;
};

export type SaleTax = {
  pricingMode: TaxPricingMode;
  referenceCents: number;
  discountCents: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  lines: readonly SaleTaxLine[];
};

export type TaxEngineError =
  | "amount_not_integer"
  | "amount_negative"
  | "discount_exceeds_price"
  | "rate_out_of_range"
  | "duplicate_tax"
  | "refund_exceeds_remaining"
  | "inconsistent_sale";

export type TaxResult<T> = { ok: true; value: T } | { ok: false; error: TaxEngineError };

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isCalendarDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function isCents(n: number): boolean {
  return Number.isSafeInteger(n);
}

export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n || denominator <= 0n) throw new RangeError("divRoundHalfUp: non-negative numerator and positive denominator only");
  return (2n * numerator + denominator) / (2n * denominator);
}

function validRate(rate: number): boolean {
  return Number.isSafeInteger(rate) && rate >= RATE_MILLI_PCT_MIN && rate <= RATE_MILLI_PCT_MAX;
}

function itemMatches(a: TaxableItem, b: TaxableItem): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== "service" || a.serviceId === (b as { serviceId: string }).serviceId;
}

export function selectApplicableTaxes(
  taxes: readonly ConfiguredTax[],
  item: TaxableItem,
  taxDate: string,
): TaxLineInput[] {
  if (!isCalendarDate(taxDate)) return [];
  return taxes
    .filter((t) => isCalendarDate(t.effectiveFrom) && t.effectiveFrom <= taxDate)
    .filter((t) => t.effectiveTo === null || (isCalendarDate(t.effectiveTo) && taxDate <= t.effectiveTo))
    .filter((t) => t.appliesTo.some((a) => itemMatches(a, item)))
    .slice()
    .sort((a, b) => a.position - b.position || (a.studioTaxId < b.studioTaxId ? -1 : 1))
    .map(({ studioTaxId, name, rateMilliPct, registrationNumber }) => ({ studioTaxId, name, rateMilliPct, registrationNumber }));
}

function shareByWeights(amount: bigint, weights: readonly bigint[]): bigint[] {
  const total = weights.reduce((s, w) => s + w, 0n);
  if (total === 0n) return weights.map(() => 0n);
  const floors = weights.map((w) => (amount * w) / total);
  const remainders = weights.map((w, i) => ({ i, r: (amount * w) % total }));
  let left = amount - floors.reduce((s, f) => s + f, 0n);
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of remainders) {
    if (left === 0n) break;
    floors[i] += 1n;
    left -= 1n;
  }
  return floors;
}

export function computeSaleTax(input: {
  pricingMode: TaxPricingMode;
  referenceCents: number;
  discountCents: number;
  lines: readonly TaxLineInput[];
}): TaxResult<SaleTax> {
  const { pricingMode, referenceCents, discountCents, lines } = input;
  if (!isCents(referenceCents) || !isCents(discountCents)) return { ok: false, error: "amount_not_integer" };
  if (referenceCents < 0 || discountCents < 0) return { ok: false, error: "amount_negative" };
  if (discountCents > referenceCents) return { ok: false, error: "discount_exceeds_price" };
  if (lines.some((l) => !validRate(l.rateMilliPct))) return { ok: false, error: "rate_out_of_range" };
  if (new Set(lines.map((l) => l.studioTaxId)).size !== lines.length) return { ok: false, error: "duplicate_tax" };

  const net = BigInt(referenceCents - discountCents);
  let subtotal: bigint;
  let taxes: bigint[];
  if (pricingMode === "exclusive") {
    subtotal = net;
    taxes = lines.map((l) => divRoundHalfUp(subtotal * BigInt(l.rateMilliPct), WHOLE));
  } else {
    const rateSum = lines.reduce((s, l) => s + BigInt(l.rateMilliPct), 0n);
    subtotal = divRoundHalfUp(net * WHOLE, WHOLE + rateSum);
    taxes = shareByWeights(net - subtotal, lines.map((l) => BigInt(l.rateMilliPct)));
  }
  const tax = taxes.reduce((s, t) => s + t, 0n);
  return {
    ok: true,
    value: {
      pricingMode,
      referenceCents,
      discountCents,
      subtotalCents: Number(subtotal),
      taxCents: Number(tax),
      totalCents: Number(subtotal + tax),
      lines: lines.map((l, i) => ({ ...l, taxableCents: Number(subtotal), taxCents: Number(taxes[i]) })),
    },
  };
}

export type ServiceTaxChoice =
  | { kind: "no_tax_configured" }
  | { kind: "exempt" }
  | { kind: "named_tax"; tax: TaxLineInput; pricingMode: TaxPricingMode };

export type ServiceLineTax = SaleTax & { treatment: ServiceTaxChoice["kind"] };

export function computeServiceLineTax(input: { priceCents: number; choice: ServiceTaxChoice }): TaxResult<ServiceLineTax> {
  const { priceCents, choice } = input;
  const sale =
    choice.kind === "named_tax"
      ? computeSaleTax({ pricingMode: choice.pricingMode, referenceCents: priceCents, discountCents: 0, lines: [choice.tax] })
      : computeSaleTax({ pricingMode: "exclusive", referenceCents: priceCents, discountCents: 0, lines: [] });
  return sale.ok ? { ok: true, value: { ...sale.value, treatment: choice.kind } } : sale;
}

export function sumVisitLines(lines: readonly SaleTax[]): { subtotalCents: number; taxCents: number; totalCents: number } {
  return lines.reduce(
    (sum, l) => ({ subtotalCents: sum.subtotalCents + l.subtotalCents, taxCents: sum.taxCents + l.taxCents, totalCents: sum.totalCents + l.totalCents }),
    { subtotalCents: 0, taxCents: 0, totalCents: 0 },
  );
}

export function isConsistentSale(sale: SaleTax): boolean {
  const lineSum = sale.lines.reduce((s, l) => s + l.taxCents, 0);
  return (
    [sale.subtotalCents, sale.taxCents, sale.totalCents, ...sale.lines.map((l) => l.taxCents)].every((n) => isCents(n) && n >= 0) &&
    lineSum === sale.taxCents &&
    sale.subtotalCents + sale.taxCents === sale.totalCents
  );
}

export type TaxShare = {
  subtotalCents: number;
  taxCents: number;
  lineTaxCents: number[];
};

export function allocateWithinSale(input: {
  sale: SaleTax;
  amountCents: number;
  priorAmountCents: number;
  priorLineTaxCents: readonly number[];
}): TaxResult<TaxShare> {
  const { sale, amountCents, priorAmountCents, priorLineTaxCents } = input;
  if (!isConsistentSale(sale) || priorLineTaxCents.length !== sale.lines.length) return { ok: false, error: "inconsistent_sale" };
  if (!isCents(amountCents) || !isCents(priorAmountCents) || !priorLineTaxCents.every(isCents)) return { ok: false, error: "amount_not_integer" };
  if (amountCents < 0 || priorAmountCents < 0 || priorLineTaxCents.some((t) => t < 0)) return { ok: false, error: "amount_negative" };
  if (priorLineTaxCents.some((t, i) => t > sale.lines[i].taxCents)) return { ok: false, error: "inconsistent_sale" };
  if (priorAmountCents + amountCents > sale.totalCents) return { ok: false, error: "refund_exceeds_remaining" };

  const remaining = sale.lines.map((line, i) => BigInt(line.taxCents - priorLineTaxCents[i]));
  const remainingTotal = remaining.reduce((sum, r) => sum + r, 0n);
  const cumulativeTax = sale.totalCents === 0 ? 0n : divRoundHalfUp(BigInt(priorAmountCents + amountCents) * BigInt(sale.taxCents), BigInt(sale.totalCents));
  const priorTax = BigInt(priorLineTaxCents.reduce((sum, t) => sum + t, 0));
  const stepTax = cumulativeTax - priorTax < 0n ? 0n : cumulativeTax - priorTax > remainingTotal ? remainingTotal : cumulativeTax - priorTax;
  const lineTaxCents = shareByWeights(stepTax, remaining).map(Number);
  const taxCents = lineTaxCents.reduce((s, t) => s + t, 0);
  if (taxCents > amountCents) return { ok: false, error: "inconsistent_sale" };
  return { ok: true, value: { subtotalCents: amountCents - taxCents, taxCents, lineTaxCents } };
}

export function computeRefundReversal(input: {
  sale: SaleTax;
  refundCents: number;
  priorRefundedCents: number;
  priorReversedLineTaxCents: readonly number[];
}): TaxResult<TaxShare> {
  return allocateWithinSale({
    sale: input.sale,
    amountCents: input.refundCents,
    priorAmountCents: input.priorRefundedCents,
    priorLineTaxCents: input.priorReversedLineTaxCents,
  });
}

const RATE_TEXT = /^(\d{1,2})(?:\.(\d{1,3}))?$/;

export function parseRatePercent(raw: string): TaxResult<RateMilliPct> {
  const m = RATE_TEXT.exec(raw.trim());
  if (!m) return { ok: false, error: "rate_out_of_range" };
  const value = Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0"));
  return validRate(value) ? { ok: true, value } : { ok: false, error: "rate_out_of_range" };
}

export function formatRatePercent(rate: RateMilliPct): string {
  const whole = Math.trunc(rate / 1000);
  const frac = String(rate % 1000).padStart(3, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

export function normalizeGstHstRegistration(raw: string): string | null {
  const compact = raw.replace(/\s+/g, "").toUpperCase();
  return /^\d{9}RT\d{4}$/.test(compact) ? compact : null;
}
