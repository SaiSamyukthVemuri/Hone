"use client";

import { useRef, useState, useTransition } from "react";
import type { TaxCardRow } from "@/lib/billing/tax/settings-card";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { normalizeTaxName } from "@/lib/billing/tax/setup-draft";
import { disableTaxCollectionAction, createStudioTaxAction, endStudioTaxAction, setServiceTaxAction, withdrawStudioTaxAction } from "./tax-actions";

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
            <div className="grid gap-3 sm:grid-cols-3">
        <FieldLabel label="Name" required>
          <input name="label" required maxLength={50} autoComplete="off" onBlur={(e) => { e.currentTarget.value = normalizeTaxName(e.currentTarget.value); }} className={fieldControlClass()} />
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

export function TurnOffTaxButton({ version }: { version: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <>
      <Button type="button" size="sm" variant="secondary" onClick={() => { setError(null); setOpen(true); }}>
        Turn off tax collection
      </Button>
      <ConfirmDialog
        open={open}
        title="Turn off tax collection?"
        description="New sales won't include tax. Past bills, receipts and refunds keep their tax details."
        confirmLabel="Turn off"
        busyLabel="Turning off…"
        tone="danger"
        pending={pending}
        error={error}
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          const data = new FormData();
          data.set("version", String(version));
          data.set("disable", "on");
          setError(null);
          startTransition(async () => {
            const result = await disableTaxCollectionAction(data);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            setOpen(false);
            router.refresh();
          });
        }}
      />
    </>
  );
}
