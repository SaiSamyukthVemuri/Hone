"use client";

import { useRef, useState, useTransition } from "react";
import type { TaxCardRow } from "@/lib/billing/tax/settings-card";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { changeStudioTaxRateAction, disableTaxCollectionAction, confirmTaxCollectionAction, createStudioTaxAction, endStudioTaxAction, setServiceTaxAction, withdrawStudioTaxAction } from "./tax-actions";

export function NewTaxForm() {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <form
      ref={formRef}
      data-testid="new-tax-form"
      className="mt-4 flex flex-col gap-3 border-t border-line pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        setError(null);
        startTransition(async () => {
          const result = await createStudioTaxAction(data);
          if (!result.ok) {
            setError(result.error);
            return;
          }
          formRef.current?.reset();
          router.refresh();
        });
      }}
    >
      <h4 className="text-sm font-medium text-fg">Add a tax</h4>
      <div className="grid gap-3 sm:grid-cols-3">
        <FieldLabel label="Name" required>
          <input name="label" required maxLength={50} autoComplete="off" className={fieldControlClass()} />
        </FieldLabel>
        <FieldLabel label="Rate (%)" required>
          <input name="rate" required inputMode="decimal" autoComplete="off" className={fieldControlClass()} />
        </FieldLabel>
        <FieldLabel label="Starts on" required>
          <input name="effective_from" type="date" required className={fieldControlClass()} />
        </FieldLabel>
      </div>
      <p className="text-sm text-fg-muted">Check that the rate is correct before you add it.</p>
      <label className="flex items-center gap-2 text-sm text-fg">
        <input name="rate_confirmed" type="checkbox" required />
        I&apos;ve confirmed this rate
      </label>
      {error && <p role="alert" className="text-sm text-danger-fg">{error}</p>}
      <div>
        <Button type="submit" variant="primary" pending={pending} busyLabel="Adding…">Add tax</Button>
      </div>
    </form>
  );
}

export function ChangeTaxRateButton({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!open) {
    return <Button type="button" size="sm" variant="quiet" onClick={() => setOpen(true)}>Change rate</Button>;
  }
  return (
    <form
      data-testid="change-tax-rate-form"
      className="flex w-full flex-col gap-3 pt-2"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        data.set("studio_tax_id", id);
        setError(null);
        startTransition(async () => {
          const result = await changeStudioTaxRateAction(data);
          if (!result.ok) {
            setError(result.error);
            return;
          }
          setOpen(false);
          router.refresh();
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <FieldLabel label={`New ${label} rate (%)`} required>
          <input name="rate" required inputMode="decimal" autoComplete="off" className={fieldControlClass()} />
        </FieldLabel>
        <FieldLabel label="Starts on" required>
          <input name="effective_from" type="date" required className={fieldControlClass()} />
        </FieldLabel>
      </div>
      <p className="text-sm text-fg-muted">Visits before the start date keep the current rate. Services using {label} move to the new rate.</p>
      <label className="flex items-center gap-2 text-sm text-fg">
        <input name="rate_confirmed" type="checkbox" required />
        I&apos;ve confirmed this rate
      </label>
      {error && <p role="alert" className="text-sm text-danger-fg">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" pending={pending} busyLabel="Saving…">Save new rate</Button>
        <Button type="button" size="sm" variant="quiet" disabled={pending} onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}

const STOP_COPY = {
  end: { open: "End", confirm: (label: string) => `Stop charging ${label} from today? This can't be undone.`, action: "End tax", busy: "Ending…", run: endStudioTaxAction },
  withdraw: { open: "Withdraw", confirm: (label: string) => `Withdraw ${label}? It will be removed from your taxes.`, action: "Withdraw tax", busy: "Withdrawing…", run: withdrawStudioTaxAction },
} as const;

export function StopTaxButton({ id, label, kind }: { id: string; label: string; kind: keyof typeof STOP_COPY }) {
  const copy = STOP_COPY[kind];
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!confirming) {
    return <Button type="button" size="sm" variant="quiet" onClick={() => setConfirming(true)}>{copy.open}</Button>;
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-fg">{copy.confirm(label)}</span>
      <Button
        type="button"
        size="sm"
        variant="danger"
        pending={pending}
        busyLabel={copy.busy}
        onClick={() => {
          const data = new FormData();
          data.set("studio_tax_id", id);
          setError(null);
          startTransition(async () => {
            const result = await copy.run(data);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            setConfirming(false);
            router.refresh();
          });
        }}
      >
        {copy.action}
      </Button>
      <Button type="button" size="sm" variant="quiet" disabled={pending} onClick={() => setConfirming(false)}>Cancel</Button>
      {error && <span role="alert" className="w-full text-sm text-danger-fg">{error}</span>}
    </span>
  );
}

const NOT_TAXED = "exempt";

export function ServiceTaxSelect({ serviceId, name, decided, taxId, taxes }: {
  serviceId: string;
  name: string;
  decided: boolean;
  taxId: string | null;
  taxes: readonly TaxCardRow[];
}) {
  const router = useRouter();
  const stored = taxId ?? (decided ? NOT_TAXED : "");
  const [value, setValue] = useState(stored);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <span className="flex min-w-0 max-w-full flex-col gap-1">
      <select
        aria-label={`Tax for ${name}`}
        value={value}
        disabled={pending}
        className={fieldControlClass({ fullWidth: false })}
        onChange={(event) => {
          const previous = value;
          const next = event.target.value;
          const data = new FormData();
          data.set("service_id", serviceId);
          data.set("studio_tax_id", next);
          setValue(next);
          setError(null);
          startTransition(async () => {
            const result = await setServiceTaxAction(data);
            if (!result.ok) {
              setValue(previous);
              setError(result.error);
            }
            router.refresh();
          });
        }}
      >
        {!decided && <option value="" disabled>Choose…</option>}
        <option value={NOT_TAXED}>Not taxed</option>
        {taxes.map((tax) => (
          <option key={tax.id} value={tax.id}>
            {tax.label} ({tax.rate}){tax.starts && ` · ${tax.starts}`}
          </option>
        ))}
      </select>
      {error && <span role="alert" className="text-sm text-danger-fg">{error}</span>}
    </span>
  );
}

export function CollectionForm({ enabled, version, registration }: { enabled: boolean; version: number; registration: string | null }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  return (
    <form className="grid gap-4 rounded-lg border border-line bg-surface p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const data = new FormData(event.currentTarget);
        setError(null);
        startTransition(async () => {
          const result = await (enabled ? disableTaxCollectionAction(data) : confirmTaxCollectionAction(data));
          if (!result.ok) setError(result.error);
          else router.refresh();
        });
      }}>
      <h3 className="font-medium">{enabled ? "Disable" : "Enable"} tax collection</h3>
      <input type="hidden" name="version" value={version} />
      {enabled ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="disable" required />
          Stop collecting tax on new sales. Existing bills, receipts and refunds keep their original tax details.
        </label>
      ) : (
        <>
      <FieldLabel label="Tax registration number (optional)">
        <input name="registration" autoComplete="off" maxLength={50} defaultValue={registration ?? ""} className={fieldControlClass()} />
      </FieldLabel>
      <p className="text-sm text-fg-muted">If provided, this number appears on applicable client receipts. Rates apply by visit date. No-show and late cancellation fees are excluded.</p>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="responsibility" required />
        I accept responsibility for tax registration, rates, which services are taxable, and remitting the taxes collected.
      </label>
        </>
      )}
      {error && <p role="alert" className="text-sm text-danger-fg">{error}</p>}
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : enabled ? "Disable tax collection" : "Enable tax collection"}</Button>
    </form>
  );
}
