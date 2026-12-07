"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { createStudioTaxAction, endStudioTaxAction } from "./tax-actions";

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
      {error && <p role="alert" className="text-sm text-danger-fg">{error}</p>}
      <div>
        <Button type="submit" variant="primary" pending={pending} busyLabel="Adding…">Add tax</Button>
      </div>
    </form>
  );
}

export function EndTaxButton({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!confirming) {
    return <Button type="button" size="sm" variant="quiet" onClick={() => setConfirming(true)}>End</Button>;
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-fg">Stop charging {label} from today? This can&apos;t be undone.</span>
      <Button
        type="button"
        size="sm"
        variant="danger"
        pending={pending}
        busyLabel="Ending…"
        onClick={() => {
          const data = new FormData();
          data.set("studio_tax_id", id);
          setError(null);
          startTransition(async () => {
            const result = await endStudioTaxAction(data);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            setConfirming(false);
            router.refresh();
          });
        }}
      >
        End tax
      </Button>
      <Button type="button" size="sm" variant="quiet" disabled={pending} onClick={() => setConfirming(false)}>Cancel</Button>
      {error && <span role="alert" className="w-full text-sm text-danger-fg">{error}</span>}
    </span>
  );
}
