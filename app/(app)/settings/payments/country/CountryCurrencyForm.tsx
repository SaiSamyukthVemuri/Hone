"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useUnsavedChangesGuard } from "@/components/settings/unsaved-changes";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { currencyLabel, currencyName } from "@/lib/billing/payment-jurisdiction";
import {
  COUNTRY_BLOCK_MESSAGES,
  COUNTRY_OPTIONS,
  countryLabel,
  jurisdictionFor,
  parseCountry,
  type CountryFix,
  type StudioCountryView,
} from "@/lib/billing/studio-country";
import { saveStudioCountryAction } from "../country-actions";

const FIX_LINKS: Record<CountryFix, { href: string; label: string }> = {
  taxes: { href: "/settings/payments/taxes", label: "Go to Taxes" },
  payment_setup: { href: "/settings/payments/setup", label: "Go to Payment setup" },
};

type Message = { kind: "saved"; text: string } | { kind: "error"; text: string; fix?: CountryFix } | null;

export function CountryCurrencyForm({ view }: { view: StudioCountryView }) {
  const router = useRouter();
  const savedCountry = view.saved?.country ?? "";
  const [choice, setChoice] = useState<string>(savedCountry);
  const [message, setMessage] = useState<Message>(null);
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const chosen = parseCountry(choice);
  const target = chosen ? jurisdictionFor(chosen) : null;
  const dirty = choice !== savedCountry;
  useUnsavedChangesGuard("payments-country-currency", dirty);

  const changeBlocked = view.saved !== null && view.blocked !== null;

  return (
    <div className="flex flex-col gap-4">
      {view.saved && (
        <div data-testid="country-currency-saved" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-4">
          <p className="text-sm text-fg">
            <span className="text-fg-muted">Country:</span> <span className="font-medium">{countryLabel(view.saved.country)}</span>
            <span className="text-fg-muted"> · Currency:</span> <span className="font-medium">{currencyLabel(view.saved.currency)}</span>
          </p>
          {!changeBlocked && !editing && (
            <Button type="button" size="sm" variant="secondary" onClick={() => setEditing(true)}>Change</Button>
          )}
        </div>
      )}

      {changeBlocked ? (
        <p data-testid="country-currency-locked" className="text-sm text-fg-muted">
          {COUNTRY_BLOCK_MESSAGES[view.blocked!]}
        </p>
      ) : (view.saved === null || editing) && (
        <form
          className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (pending) return;
            const data = new FormData(event.currentTarget);
            setMessage(null);
            startTransition(async () => {
              const result = await saveStudioCountryAction(data);
              if (!result.ok) {
                setMessage({ kind: "error", text: result.error, fix: result.fix });
                return;
              }
              setMessage({ kind: "saved", text: `Saved. Clients pay in ${currencyName(result.saved.currency)}.` });
              router.refresh();
            });
          }}
        >
          <input type="hidden" name="expected_country" value={savedCountry} />
          <FieldLabel
            label="Country"
            required
            hint={target ? `Clients pay in ${currencyName(target.currency)} (${currencyLabel(target.currency)}).` : "Your clients pay in this country's currency."}
          >
            <select
              name="country"
              required
              value={choice}
              disabled={pending}
              onChange={(event) => {
                setChoice(event.target.value);
                setMessage(null);
              }}
              className={fieldControlClass({ fullWidth: false, className: "sm:min-w-64" })}
            >
              {!view.saved && <option value="" disabled>Choose a country</option>}
              {COUNTRY_OPTIONS.map((option) => (
                <option key={option.country} value={option.country}>{option.label}</option>
              ))}
            </select>
          </FieldLabel>

          {view.hasPrices && target && (
            <label className="flex items-start gap-2 text-sm text-fg">
              <input type="checkbox" name="prices_confirmed" required className="mt-0.5" />
              <span>
                My existing prices and fees are in {currencyName(target.currency)}. Hone keeps the amounts as entered.
              </span>
            </label>
          )}

          <details className="text-sm text-fg-muted">
            <summary className="cursor-pointer select-none">What this changes</summary>
            <div className="mt-2 flex flex-col gap-2">
              <p>Hone shows your prices, charges clients and records payments in this currency.</p>
              <p>Hone never converts amounts. A price of 80 stays 80 in the new currency.</p>
              <p>Your Hone subscription is billed separately and does not change.</p>
              <p>Once your studio connects to Stripe or takes a payment, only Hone support can change the country.</p>
            </div>
          </details>

          {message && (
            message.kind === "saved" ? (
              <p role="status" className="text-sm text-success-fg">{message.text}</p>
            ) : (
              <p role="alert" className="text-sm text-danger-fg">
                {message.text}
                {message.fix && (
                  <>
                    {" "}
                    <Link href={FIX_LINKS[message.fix].href} className="font-medium underline underline-offset-2">
                      {FIX_LINKS[message.fix].label}
                    </Link>
                  </>
                )}
              </p>
            )
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" pending={pending} busyLabel="Saving…" disabled={!chosen || !dirty}>
              {view.saved ? "Change country" : "Save country"}
            </Button>
            {view.saved && (
              <Button
                type="button"
                variant="quiet"
                disabled={pending}
                onClick={() => {
                  setChoice(savedCountry);
                  setMessage(null);
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
