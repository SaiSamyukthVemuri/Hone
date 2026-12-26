"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useState, useTransition, type FormEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import type { TextField } from "@/lib/insurance/words";

type Result = { ok: true } | { ok: false; error: string };

const Kept = createContext<[Result | null, (r: Result | null) => void] | null>(null);
// Constraint: goes around a form that is built again after its own save, so its answer stays.
export function KeepSaved({ children }: { children: ReactNode }) {
  return <Kept.Provider value={useState<Result | null>(null)}>{children}</Kept.Provider>;
}

// Constraint: what was typed stays in the form when a save fails, so a retry never starts again.
export function SaveForm({ onSave, label = "Save", saved = "Saved", children, onDone, onFresh, testId, extra }: {
  onSave: () => Promise<Result>; label?: string; saved?: string; children: ReactNode; onDone?: () => void; onFresh?: () => void; testId?: string; extra?: ReactNode | ((busy: boolean) => ReactNode);
}) {
  const router = useRouter();
  const [pending, run] = useTransition();
  const own = useState<Result | null>(null);
  const [message, setMessage] = useContext(Kept) ?? own;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    run(async () => {
      let r: Result;
      try { r = await onSave(); } catch { r = { ok: false, error: "We couldn't reach Hone. What you typed is still here. Please try again." }; }
      setMessage(r);
      // Constraint: busy until the new data is here, so nothing acts on the version from before.
      if (r.ok) { onDone?.(); run(() => { router.refresh(); onFresh?.(); }); }
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" data-testid={testId}>
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" pending={pending} busyLabel="Saving…">{label}</Button>
        {typeof extra === "function" ? extra(pending) : extra}
        {message && <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-sm text-fg-muted" : "text-sm text-danger-fg"}>{message.ok ? saved : message.error}</p>}
      </div>
    </form>
  );
}

export function TextFields({ fields, value, onChange }: { fields: readonly TextField[]; value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {fields.map((f) => (
        <FieldLabel key={f.key} label={f.label} hint={f.hint} className={f.wide ? "sm:col-span-2" : undefined}>
          {f.type === "textarea"
            ? <textarea rows={2} maxLength={1000} value={value[f.key] ?? ""} onChange={(e) => onChange({ ...value, [f.key]: e.target.value })} className={fieldControlClass()} />
            : <input type={f.type ?? "text"} autoComplete="off" maxLength={1000} value={value[f.key] ?? ""} onChange={(e) => onChange({ ...value, [f.key]: e.target.value })} className={fieldControlClass()} />}
        </FieldLabel>
      ))}
    </div>
  );
}

export function More({ label, open, children }: { label: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group">
      <summary className="flex min-h-[44px] w-fit cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <span aria-hidden className="size-2 -rotate-45 border-r border-b border-current group-open:rotate-45" />
        {label}
      </summary>
      <div className="flex flex-col gap-4 pt-2 pb-2">{children}</div>
    </details>
  );
}
