"use client";

import Link from "next/link";
import { useEffect, useReducer, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { StatusPill } from "@/components/ui/status-pill";
import { CountryCurrencyPrompt } from "@/components/settings/country-currency-prompt";
import { formatMoney, type PaymentCountry, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { formatRatePercent } from "@/lib/billing/tax/engine";
import type { StudioCountryView } from "@/lib/billing/studio-country";
import { COUNTRY_CURRENCY_PATH } from "@/lib/billing/studio-country";
import {
  adoptCreated,
  applyToAll,
  draftStorageKey,
  emptyRate,
  EXEMPT,
  initialDraft,
  normalizeTaxName,
  parseStoredDraft,
  priceWithTax,
  rateErrors,
  rateMilliPctOf,
  rateRef,
  reconcileDraft,
  type DraftRate,
  type NewRate,
  type SavedRate,
  type SetupService,
  type SetupStep,
  type TaxSetupDraft,
} from "@/lib/billing/tax/setup-draft";
import { CountryCurrencyForm } from "../country/CountryCurrencyForm";
import { enableTaxesFromSetupAction } from "../tax-actions";

export type TaxSetupFlowProps = {
  studioId: string;
  userId: string;
  version: number;
  country: PaymentCountry | null;
  currency: PaymentCurrency | null;
  countryView: StudioCountryView | null;
  registration: string | null;
  savedRates: SavedRate[];
  services: SetupService[];
};

type Action =
  | { type: "restore"; draft: TaxSetupDraft }
  | { type: "step"; step: SetupStep }
  | { type: "rate"; key: string; patch: Partial<Omit<NewRate, "kind" | "key">> }
  | { type: "add-rate"; key: string }
  | { type: "remove-rate"; ref: string }
  | { type: "registration"; value: string }
  | { type: "rates-confirmed"; value: boolean }
  | { type: "assign"; serviceId: string; ref: string }
  | { type: "apply-all"; services: readonly SetupService[]; ref: string }
  | { type: "fill-missing"; services: readonly SetupService[] }
  | { type: "created"; created: Record<string, string> };

function reducer(draft: TaxSetupDraft, action: Action): TaxSetupDraft {
  switch (action.type) {
    case "restore":
      return action.draft;
    case "step":
      return { ...draft, step: action.step };
    case "rate":
      return {
        ...draft,
        ratesConfirmed: false,
        rates: draft.rates.map((r) => (r.kind === "new" && r.key === action.key ? { ...r, ...action.patch } : r)),
      };
    case "add-rate":
      return { ...draft, ratesConfirmed: false, rates: [...draft.rates, emptyRate(action.key)] };
    case "remove-rate": {
      const assignments = Object.fromEntries(Object.entries(draft.assignments).filter(([, ref]) => ref !== action.ref));
      return { ...draft, rates: draft.rates.filter((r) => rateRef(r) !== action.ref), assignments };
    }
    case "registration":
      return { ...draft, registration: action.value };
    case "rates-confirmed":
      return { ...draft, ratesConfirmed: action.value };
    case "assign":
      return { ...draft, assignments: { ...draft.assignments, [action.serviceId]: action.ref } };
    case "apply-all":
      return applyToAll(draft, action.services, action.ref);
    case "fill-missing": {
      const first = draft.rates[0];
      if (!first) return draft;
      const missing = action.services.filter((s) => !(s.serviceId in draft.assignments));
      if (missing.length === 0) return draft;
      return { ...draft, assignments: { ...draft.assignments, ...Object.fromEntries(missing.map((s) => [s.serviceId, rateRef(first)])) } };
    }
    case "created":
      return adoptCreated(draft, action.created);
  }
}

function withSession<T>(run: (session: Storage) => T): T | null {
  try {
    return run(window.sessionStorage);
  } catch {
    return null;
  }
}

function nextKey(rates: readonly DraftRate[]): string {
  const used = rates.flatMap((r) => (r.kind === "new" ? [Number(r.key.slice(1)) || 0] : []));
  return `r${Math.max(0, ...used) + 1}`;
}

const STEPS: ReadonlyArray<{ step: SetupStep; label: string }> = [
  { step: 1, label: "Turn on" },
  { step: 2, label: "Tax rates" },
  { step: 3, label: "Services" },
  { step: 4, label: "Review" },
];

function StepIndicator({ step }: { step: SetupStep }) {
  return (
    <ol aria-label="Tax setup steps" className="grid grid-cols-4 gap-2">
      {STEPS.map((s) => {
        const state = s.step < step ? "done" : s.step === step ? "current" : "next";
        return (
          <li
            key={s.step}
            aria-current={state === "current" ? "step" : undefined}
            className="flex flex-col gap-1.5"
          >
            <span
              aria-hidden="true"
              className={`h-1 rounded-full transition-colors duration-[var(--hone-duration-ui)] ${state === "next" ? "bg-line" : "bg-accent"}`}
            />
            <span className={`text-xs ${state === "current" ? "font-medium text-fg" : "text-fg-muted"}`}>
              <span className="sr-only">Step {s.step} of 4: </span>
              {s.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function TaxSetupFlow(props: TaxSetupFlowProps) {
  const { studioId, userId, version, country, currency, countryView, registration, savedRates, services } = props;
  const router = useRouter();
  const storageKey = draftStorageKey(studioId, userId);
  const [draft, dispatch] = useReducer(reducer, undefined, () => initialDraft({ rates: savedRates, services, registration, newKey: () => "r1" }));
  const [restored, setRestored] = useState(false);
  const [wantsCountry, setWantsCountry] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [responsibility, setResponsibility] = useState(false);
  const [message, setMessage] = useState<{ text: string; fix?: "country" } | null>(null);
  const [pending, startTransition] = useTransition();
  const headingRef = useRef<HTMLHeadingElement>(null);

  const live = useRef({ rates: savedRates, services });
  useEffect(() => {
    const stored = withSession((session) => parseStoredDraft(session.getItem(storageKey)));
    if (stored) dispatch({ type: "restore", draft: reconcileDraft(stored, live.current) });
    setRestored(true);
  }, [storageKey]);

  useEffect(() => {
    if (restored) withSession((session) => session.setItem(storageKey, JSON.stringify(draft)));
  }, [draft, restored, storageKey]);

  useEffect(() => {
    if (wantsCountry && country && draft.step === 1) {
      setWantsCountry(false);
      dispatch({ type: "step", step: 2 });
    }
  }, [wantsCountry, country, draft.step]);

  function go(step: SetupStep) {
    setShowErrors(false);
    setMessage(null);
    dispatch({ type: "step", step });
    requestAnimationFrame(() => headingRef.current?.focus());
  }

  const errors = rateErrors(draft, country);
  const shownErrors = showErrors ? errors : {};

  return (
    <section aria-labelledby="tax-setup-heading" data-testid="tax-setup" className="flex flex-col gap-5 rounded-lg border border-line bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm text-fg">
          <span className="font-medium">Tax collection is off</span>
          <StatusPill>Off</StatusPill>
        </p>
        <p className="text-xs text-fg-muted">No tax is charged until you confirm in step 4.</p>
      </div>
      <StepIndicator step={draft.step} />

      {draft.step === 1 && (
        <div className="flex flex-col gap-3">
          <h3 id="tax-setup-heading" ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-fg outline-hidden">Collect tax on your services</h3>
          <p className="text-sm text-fg-muted">Hone adds your tax to service prices at checkout and shows it on client receipts.</p>
          {wantsCountry && !country ? (
            <div className="flex flex-col gap-3 border-t border-line pt-4">
              <p className="text-sm font-medium text-fg">First, choose your studio&apos;s country</p>
              <p className="text-sm text-fg-muted">Taxes follow the country where your studio operates. You&apos;ll continue here once it&apos;s saved.</p>
              {countryView ? (
                <CountryCurrencyForm view={countryView} />
              ) : (
                <CountryCurrencyPrompt>Set your studio&apos;s country and currency before you turn on tax collection.</CountryCurrencyPrompt>
              )}
            </div>
          ) : (
            <div>
              <Button type="button" variant="primary" onClick={() => (country ? go(2) : setWantsCountry(true))}>
                Enable tax collection
              </Button>
            </div>
          )}
        </div>
      )}

      {draft.step === 2 && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h3 id="tax-setup-heading" ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-fg outline-hidden">Tax rates</h3>
            <p className="text-sm text-fg-muted">Each service uses one rate. Add more if some services use a different rate.</p>
          </div>
          {shownErrors.rates && <p role="alert" className="text-sm text-danger-fg">{shownErrors.rates}</p>}
          <ul className="flex flex-col gap-3">
            {draft.rates.map((rate) => (
              <li key={rateRef(rate)} data-rate-row={rateRef(rate)} className="rounded-md border border-line p-3">
                {rate.kind === "existing" ? (
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                    <span className="font-medium text-fg">{rate.label}</span>
                    <span className="text-fg">{formatRatePercent(rate.rateMilliPct)}% <span className="text-fg-muted">from {rate.effectiveFrom}</span></span>
                    <span className="w-full text-xs text-fg-muted">Saved earlier. You can end it after setup.</span>
                  </div>
                ) : (
                  <NewRateFields
                    rate={rate}
                    errors={shownErrors}
                    removable={draft.rates.length > 1}
                    onChange={(patch) => dispatch({ type: "rate", key: rate.key, patch })}
                    onRemove={() => dispatch({ type: "remove-rate", ref: rate.key })}
                  />
                )}
              </li>
            ))}
          </ul>
          <div>
            <Button type="button" size="sm" variant="quiet" onClick={() => dispatch({ type: "add-rate", key: nextKey(draft.rates) })}>
              Add another rate
            </Button>
          </div>
          <FieldLabel
            label="Registration number (optional)"
            hint={country === "CA" ? "Your GST/HST number, like 123456789RT0001. Shown on client receipts." : "Shown on client receipts when entered."}
          >
            <input
              name="registration"
              value={draft.registration}
              maxLength={50}
              autoComplete="off"
              aria-invalid={shownErrors.registration ? true : undefined}
              onChange={(e) => dispatch({ type: "registration", value: e.target.value })}
              className={fieldControlClass({ className: "sm:max-w-xs" })}
            />
          </FieldLabel>
          {shownErrors.registration && <p role="alert" className="-mt-2 text-sm text-danger-fg">{shownErrors.registration}</p>}
          {draft.rates.some((r) => r.kind === "new") && (
            <label className="flex items-start gap-2 text-sm text-fg">
              <input
                type="checkbox"
                name="rates-confirmed"
                checked={draft.ratesConfirmed}
                onChange={(e) => dispatch({ type: "rates-confirmed", value: e.target.checked })}
                className="mt-0.5"
              />
              I&apos;ve checked that these rates are correct
            </label>
          )}
          {shownErrors.confirm && <p role="alert" className="-mt-2 text-sm text-danger-fg">{shownErrors.confirm}</p>}
          <StepActions
            onBack={() => go(1)}
            primary={
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  if (Object.keys(errors).length > 0) {
                    setShowErrors(true);
                    return;
                  }
                  dispatch({ type: "fill-missing", services });
                  go(3);
                }}
              >
                Continue
              </Button>
            }
          />
        </div>
      )}

      {draft.step === 3 && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h3 id="tax-setup-heading" ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-fg outline-hidden">Services</h3>
            <p className="text-sm text-fg-muted">Untick a service to leave it untaxed. Prices show before and after tax.</p>
          </div>
          {services.length === 0 ? (
            <p className="text-sm text-fg">
              Add a service first, then come back to finish.{" "}
              <Link href="/settings/services" className="font-medium underline underline-offset-2">Go to Services</Link>
            </p>
          ) : (
            <>
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => dispatch({ type: "apply-all", services, ref: rateRef(draft.rates[0]) })}
                >
                  Apply to all services
                </Button>
              </div>
              <ul className="divide-y divide-line border-y border-line">
                {services.map((service) => (
                  <ServiceRow
                    key={service.serviceId}
                    service={service}
                    rates={draft.rates}
                    assigned={draft.assignments[service.serviceId] ?? EXEMPT}
                    currency={currency}
                    onAssign={(ref) => dispatch({ type: "assign", serviceId: service.serviceId, ref })}
                  />
                ))}
              </ul>
            </>
          )}
          {message && draft.step === 3 && <p role="alert" className="text-sm text-danger-fg">{message.text}</p>}
          <StepActions
            onBack={() => go(2)}
            primary={
              <Button
                type="button"
                variant="primary"
                disabled={services.length === 0}
                onClick={() => {
                  if (!services.some((s) => (draft.assignments[s.serviceId] ?? EXEMPT) !== EXEMPT)) {
                    setMessage({ text: "Choose at least one service to tax." });
                    return;
                  }
                  go(4);
                }}
              >
                Continue
              </Button>
            }
          />
        </div>
      )}

      {draft.step === 4 && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h3 id="tax-setup-heading" ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-fg outline-hidden">Review and confirm</h3>
            <p className="text-sm text-fg-muted">Check everything below. Tax collection starts only when you confirm.</p>
          </div>
          <ReviewSummary draft={draft} services={services} currency={currency} />
          <p className="text-sm text-fg-muted">Tax applies by visit date. No-show and late cancellation fees are not taxed.</p>
          <label className="flex items-start gap-2 text-sm text-fg">
            <input type="checkbox" name="responsibility" checked={responsibility} onChange={(e) => setResponsibility(e.target.checked)} className="mt-0.5" />
            I accept responsibility for tax registration, rates, which services are taxable, and remitting the taxes collected.
          </label>
          {message && (
            <p role="alert" className="text-sm text-danger-fg">
              {message.text}
              {message.fix === "country" && <> <Link href={COUNTRY_CURRENCY_PATH} className="font-medium underline underline-offset-2">Set country &amp; currency</Link></>}
            </p>
          )}
          <StepActions
            onBack={() => go(3)}
            disabled={pending}
            primary={
              <Button
                type="button"
                variant="primary"
                pending={pending}
                busyLabel="Enabling…"
                onClick={() => {
                  setMessage(null);
                  if (!responsibility) {
                    setMessage({ text: "Confirm your tax responsibilities to continue." });
                    return;
                  }
                  startTransition(async () => {
                    const shown = { ...Object.fromEntries(services.map((s) => [s.serviceId, EXEMPT])), ...draft.assignments };
                    const result = await enableTaxesFromSetupAction({ draft: { ...draft, assignments: shown }, version, responsibility: true });
                    if (!result.ok) {
                      dispatch({ type: "created", created: result.created });
                      setMessage({ text: result.error, fix: result.fix });
                      return;
                    }
                    withSession((session) => session.removeItem(storageKey));
                    setRestored(false);
                    router.refresh();
                  });
                }}
              >
                Confirm and enable taxes
              </Button>
            }
          />
        </div>
      )}
    </section>
  );
}

function ReviewSummary({ draft, services, currency }: { draft: TaxSetupDraft; services: readonly SetupService[]; currency: PaymentCurrency | null }) {
  const byRef = new Map(draft.rates.map((r) => [rateRef(r), r]));
  return (
    <dl data-testid="tax-review" className="grid gap-3 text-sm sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-x-4">
      <dt className="text-fg-muted">Rates</dt>
      <dd className="flex flex-col gap-1 text-fg">
        {draft.rates.map((r) => (
          <span key={rateRef(r)}>
            <span className="font-medium">{r.label.trim()}</span> {r.kind === "existing" ? formatRatePercent(r.rateMilliPct) : r.ratePercent}%
            <span className="text-fg-muted"> from {r.effectiveFrom}</span>
          </span>
        ))}
      </dd>
      <dt className="text-fg-muted">Registration number</dt>
      <dd className="text-fg">{draft.registration.trim() || <span className="text-fg-muted">None. You can add it later.</span>}</dd>
      <dt className="text-fg-muted">Services</dt>
      <dd>
        <ul className="flex flex-col gap-1">
          {services.map((service) => {
            const rate = byRef.get(draft.assignments[service.serviceId] ?? EXEMPT);
            const prices = rate ? priceWithTax(service.priceCents, rateMilliPctOf(rate)) : null;
            return (
              <li key={service.serviceId} data-review-service={service.serviceId} className="flex flex-wrap justify-between gap-x-3 text-fg">
                <span className="min-w-0 break-words">{service.name}</span>
                <span className="tabular-nums text-fg-muted">
                  {rate ? `${rate.label.trim()}` : "Not taxed"}
                  {prices && <span className="text-fg"> · {formatMoney(prices.afterCents, currency)}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      </dd>
    </dl>
  );
}

function StepActions({ onBack, primary, disabled = false }: { onBack: () => void; primary: React.ReactNode; disabled?: boolean }) {
  return (
    <div className="flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
      <Button type="button" variant="quiet" disabled={disabled} onClick={onBack}>Back</Button>
      {primary}
    </div>
  );
}

function NewRateFields({ rate, errors, removable, onChange, onRemove }: {
  rate: NewRate;
  errors: Record<string, string>;
  removable: boolean;
  onChange: (patch: Partial<Omit<NewRate, "kind" | "key">>) => void;
  onRemove: () => void;
}) {
  const fieldError = (field: string) => errors[`${rate.key}.${field}`];
  return (
    <div className="flex flex-col gap-2">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.4fr)]">
        <FieldLabel label="Name" required>
          <input
            name="rate-label"
            value={rate.label}
            maxLength={50}
            autoComplete="off"
            placeholder="HST"
            aria-invalid={fieldError("label") ? true : undefined}
            onChange={(e) => onChange({ label: e.target.value })}
            onBlur={(e) => onChange({ label: normalizeTaxName(e.target.value) })}
            className={fieldControlClass()}
          />
        </FieldLabel>
        <FieldLabel label="Rate (%)" required>
          <input
            name="rate-percent"
            value={rate.ratePercent}
            inputMode="decimal"
            autoComplete="off"
            placeholder="13"
            aria-invalid={fieldError("rate") ? true : undefined}
            onChange={(e) => onChange({ ratePercent: e.target.value })}
            className={fieldControlClass()}
          />
        </FieldLabel>
        <FieldLabel label="Starts on" required>
          <input
            name="rate-starts"
            type="date"
            value={rate.effectiveFrom}
            aria-invalid={fieldError("effectiveFrom") ? true : undefined}
            onChange={(e) => onChange({ effectiveFrom: e.target.value })}
            className={fieldControlClass()}
          />
        </FieldLabel>
      </div>
      {["label", "rate", "effectiveFrom"].map((f) => fieldError(f) && <p key={f} role="alert" className="text-sm text-danger-fg">{fieldError(f)}</p>)}
      {removable && (
        <div>
          <Button type="button" size="sm" variant="quiet" onClick={onRemove}>Remove rate</Button>
        </div>
      )}
    </div>
  );
}

function ServiceRow({ service, rates, assigned, currency, onAssign }: {
  service: SetupService;
  rates: readonly DraftRate[];
  assigned: string;
  currency: PaymentCurrency | null;
  onAssign: (ref: string) => void;
}) {
  const taxed = assigned !== EXEMPT;
  const rate = taxed ? rates.find((r) => rateRef(r) === assigned) : undefined;
  const prices = rate ? priceWithTax(service.priceCents, rateMilliPctOf(rate)) : null;
  const rateName = (r: DraftRate) => `${r.label.trim() || "Unnamed"} (${r.kind === "existing" ? formatRatePercent(r.rateMilliPct) : r.ratePercent}%)`;
  return (
    <li data-service={service.serviceId} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:items-center">
      <input
        type="checkbox"
        aria-label={`Tax ${service.name}`}
        checked={taxed}
        onChange={(e) => onAssign(e.target.checked ? rateRef(rates[0]) : EXEMPT)}
        className="mt-1 size-4 sm:mt-0"
      />
      <span className="min-w-0 break-words text-sm font-medium text-fg">{service.name}</span>
      <span className="col-start-2 sm:col-start-auto">
        {taxed && rates.length > 1 && (
          <select
            aria-label={`Rate for ${service.name}`}
            value={assigned}
            onChange={(e) => onAssign(e.target.value)}
            className={fieldControlClass({ fullWidth: false })}
          >
            {rates.map((r) => <option key={rateRef(r)} value={rateRef(r)}>{rateName(r)}</option>)}
          </select>
        )}
      </span>
      <span className="col-start-2 text-sm tabular-nums sm:col-start-auto sm:text-right">
        {service.priceCents === null ? (
          <span className="text-fg-muted">No price set</span>
        ) : (
          <>
            <span className="text-fg-muted">{formatMoney(service.priceCents, currency)}</span>
            <span aria-hidden="true" className="px-1.5 text-fg-muted">→</span>
            <span className="sr-only"> becomes </span>
            {prices ? <span className="font-medium text-fg">{formatMoney(prices.afterCents, currency)}</span> : <span className="text-fg-muted">Not taxed</span>}
          </>
        )}
      </span>
    </li>
  );
}
