import type { PaymentCountry } from "@/lib/billing/payment-jurisdiction";
import { computeServiceLineTax, normalizeGstHstRegistration, parseRatePercent, type RateMilliPct } from "@/lib/billing/tax/engine";
import { isCalendarDate } from "@/lib/billing/tax/settings-card";

export type ExistingRate = { kind: "existing"; id: string; label: string; rateMilliPct: number; effectiveFrom: string };
export type NewRate = { kind: "new"; key: string; label: string; ratePercent: string; effectiveFrom: string };
export type DraftRate = ExistingRate | NewRate;

export const EXEMPT = "exempt";
export type SetupStep = 1 | 2 | 3 | 4;

export type TaxSetupDraft = {
  schema: 1;
  step: SetupStep;
  rates: DraftRate[];
  registration: string;
  ratesConfirmed: boolean;
  assignments: Record<string, string>;
};

export type SetupService = { serviceId: string; name: string; priceCents: number | null; choice: string | null };
export type SavedRate = { id: string; label: string; rateMilliPct: number; effectiveFrom: string };

export const RATE_NAME_ERROR = "Enter a tax name of up to 50 characters.";
export const RATE_VALUE_ERROR = "Enter a rate between 0.001% and 30%, with up to three decimals.";
export const RATE_DATE_ERROR = "Enter the date the tax starts.";
export const RATES_CONFIRM_ERROR = "Confirm that the rates are correct before you continue.";
export const CA_REGISTRATION_ERROR = "Enter your GST/HST number like 123456789RT0001, or leave it blank.";
export const REGISTRATION_ERROR = "Check the registration number or leave it blank.";

const ABBREVIATIONS = new Set(["hst", "gst", "pst", "qst", "tvq", "vat"]);

export function normalizeTaxName(raw: string): string {
  return raw.trim().replace(/[A-Za-z]+/g, (word) => (ABBREVIATIONS.has(word.toLowerCase()) ? word.toUpperCase() : word));
}

export function rateRef(rate: DraftRate): string {
  return rate.kind === "existing" ? rate.id : rate.key;
}

export function rateMilliPctOf(rate: DraftRate): RateMilliPct | null {
  if (rate.kind === "existing") return rate.rateMilliPct;
  const parsed = parseRatePercent(rate.ratePercent);
  return parsed.ok ? parsed.value : null;
}

export function priceWithTax(priceCents: number | null, rateMilliPct: RateMilliPct | null): { beforeCents: number; taxCents: number; afterCents: number } | null {
  if (priceCents === null || rateMilliPct === null) return null;
  const line = computeServiceLineTax({
    priceCents,
    choice: { kind: "named_tax", pricingMode: "exclusive", tax: { studioTaxId: "preview", name: "preview", rateMilliPct, registrationNumber: null } },
  });
  if (!line.ok) return null;
  return { beforeCents: line.value.subtotalCents, taxCents: line.value.taxCents, afterCents: line.value.totalCents };
}

export type RateErrors = Record<string, string>;

export function registrationError(raw: string, country: PaymentCountry | null): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (country === "CA") return normalizeGstHstRegistration(value) ? null : CA_REGISTRATION_ERROR;
  return value.length > 50 || /\p{Cc}/u.test(value) ? REGISTRATION_ERROR : null;
}

export function rateErrors(draft: TaxSetupDraft, country: PaymentCountry | null): RateErrors {
  const errors: RateErrors = {};
  if (draft.rates.length === 0) errors.rates = "Add at least one tax rate.";
  for (const rate of draft.rates) {
    if (rate.kind === "existing") continue;
    const label = rate.label.trim();
    if (label.length < 1 || label.length > 50) errors[`${rate.key}.label`] = RATE_NAME_ERROR;
    if (!parseRatePercent(rate.ratePercent).ok) errors[`${rate.key}.rate`] = RATE_VALUE_ERROR;
    if (!isCalendarDate(rate.effectiveFrom)) errors[`${rate.key}.effectiveFrom`] = RATE_DATE_ERROR;
  }
  const registration = registrationError(draft.registration, country);
  if (registration) errors.registration = registration;
  if (draft.rates.some((r) => r.kind === "new") && !draft.ratesConfirmed) errors.confirm = RATES_CONFIRM_ERROR;
  return errors;
}

export function emptyRate(key: string): NewRate {
  return { kind: "new", key, label: "", ratePercent: "", effectiveFrom: "" };
}

export function initialDraft(input: { rates: readonly SavedRate[]; services: readonly SetupService[]; registration?: string | null; newKey: () => string }): TaxSetupDraft {
  const rates: DraftRate[] = input.rates.map((r) => ({ kind: "existing", ...r }));
  const known = new Set(rates.map(rateRef));
  const assignments: Record<string, string> = {};
  for (const s of input.services) {
    if (s.choice === EXEMPT || (s.choice !== null && known.has(s.choice))) assignments[s.serviceId] = s.choice;
  }
  return {
    schema: 1,
    step: 1,
    rates: rates.length > 0 ? rates : [emptyRate(input.newKey())],
    registration: input.registration ?? "",
    ratesConfirmed: false,
    assignments,
  };
}

export function applyToAll(draft: TaxSetupDraft, services: readonly SetupService[], ref: string): TaxSetupDraft {
  return { ...draft, assignments: Object.fromEntries(services.map((s) => [s.serviceId, ref])) };
}

export function reconcileDraft(draft: TaxSetupDraft, live: { rates: readonly SavedRate[]; services: readonly SetupService[] }): TaxSetupDraft {
  const saved = new Set(live.rates.map((r) => r.id));
  const rates = draft.rates.filter((r) => r.kind === "new" || saved.has(r.id));
  const refs = new Set(rates.map(rateRef));
  const services = new Set(live.services.map((s) => s.serviceId));
  const assignments = Object.fromEntries(
    Object.entries(draft.assignments).filter(([serviceId, ref]) => services.has(serviceId) && (ref === EXEMPT || refs.has(ref))),
  );
  if (rates.length === draft.rates.length) return { ...draft, rates, assignments };
  return { ...draft, rates, assignments, step: draft.step > 2 ? 2 : draft.step, ratesConfirmed: false };
}

export function draftStorageKey(studioId: string, userId: string): string {
  return `hone:tax-setup:v1:${studioId}:${userId}`;
}

const str = (v: unknown): v is string => typeof v === "string";

function parseRate(v: unknown): DraftRate | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (r.kind === "existing" && str(r.id) && str(r.label) && Number.isInteger(r.rateMilliPct) && str(r.effectiveFrom)) {
    return { kind: "existing", id: r.id, label: r.label, rateMilliPct: r.rateMilliPct as number, effectiveFrom: r.effectiveFrom };
  }
  if (r.kind === "new" && str(r.key) && str(r.label) && str(r.ratePercent) && str(r.effectiveFrom)) {
    return { kind: "new", key: r.key, label: r.label, ratePercent: r.ratePercent, effectiveFrom: r.effectiveFrom };
  }
  return null;
}

export function parseStoredDraft(raw: string | null): TaxSetupDraft | null {
  if (raw === null) return null;
  try {
    return parseDraft(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function parseDraft(v: unknown): TaxSetupDraft | null {
  if (!v || typeof v !== "object") return null;
  const d = v as Record<string, unknown>;
  if (d.schema !== 1 || (d.step !== 1 && d.step !== 2 && d.step !== 3 && d.step !== 4)) return null;
  if (!Array.isArray(d.rates) || !str(d.registration) || typeof d.ratesConfirmed !== "boolean") return null;
  if (!d.assignments || typeof d.assignments !== "object" || Array.isArray(d.assignments)) return null;
  const rates = d.rates.map(parseRate);
  if (rates.some((r) => r === null)) return null;
  const assignments = Object.entries(d.assignments as Record<string, unknown>);
  if (!assignments.every(([, ref]) => str(ref))) return null;
  return {
    schema: 1,
    step: d.step,
    rates: rates as DraftRate[],
    registration: d.registration,
    ratesConfirmed: d.ratesConfirmed,
    assignments: Object.fromEntries(assignments) as Record<string, string>,
  };
}

export function adoptCreated(draft: TaxSetupDraft, created: Readonly<Record<string, string>>): TaxSetupDraft {
  const rates = draft.rates.map((rate): DraftRate => {
    const id = rate.kind === "new" ? created[rate.key] : undefined;
    const milli = rateMilliPctOf(rate);
    if (rate.kind === "existing" || !id || milli === null) return rate;
    return { kind: "existing", id, label: rate.label.trim(), rateMilliPct: milli, effectiveFrom: rate.effectiveFrom };
  });
  const assignments = Object.fromEntries(Object.entries(draft.assignments).map(([serviceId, ref]) => [serviceId, created[ref] ?? ref]));
  return { ...draft, rates, assignments };
}
