"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import type { PaymentMethod } from "@/lib/commissions/book";
import { moneyText } from "@/lib/commissions/input";
import type { Currency } from "@/lib/commissions/money";
import { isDay } from "@/lib/commissions/periods";
import { COMMISSIONS_PATH, PAID_BY_LABEL } from "@/lib/commissions/words";
import { addAdjustmentAction, finalizeStatementAction, recordPaymentAction, voidPaymentAction } from "./actions";

export function FinalizeStatement({ who, name, currency, start, end, label, early, due, dueText, fingerprint }: {
  who: string; name: string; currency: Currency; start: string; end: string; label: string; early: boolean; due: number; dueText: string; fingerprint: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [request] = useState(() => crypto.randomUUID());
  const [pending, run] = useTransition();
  return (
    <div>
      <Button variant="quiet" onClick={() => { setError(null); setOpen(true); }}>Finalize without paying</Button>
      <ConfirmDialog
        open={open} title={`Finalize ${label} for ${name}?`}
        description={`The total is ${dueText}. A final statement can't be edited. Later refunds and changes go into the next one.${early ? " This pay period hasn't ended yet, so anything after today goes into the next statement." : ""}`}
        confirmLabel="Finalize statement" busyLabel="Finalizing…" pending={pending} error={error} onCancel={() => setOpen(false)}
        onConfirm={() => run(async () => {
          const r = await finalizeStatementAction({ who, currency, start, end, fingerprint, due, request });
          if (r.ok) router.push(`${COMMISSIONS_PATH}/statements/${r.id}`);
          else setError(r.error);
        })}
      />
    </div>
  );
}

export function AdjustmentForm({ who, today, currencies }: { who: string; today: string; currencies: Currency[] }) {
  const router = useRouter();
  const [form, setForm] = useState({ kind: "bonus" as "bonus" | "correction", amount: "", on: today, reason: "", currency: currencies[0] ?? "cad" });
  const [request, setRequest] = useState(() => crypto.randomUUID());
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, run] = useTransition();
  const set = (x: Partial<typeof form>) => { setMessage(null); setForm({ ...form, ...x }); };
  return (
    <form data-testid="adjustment-form" className="flex flex-col gap-4" onSubmit={(e) => {
      e.preventDefault();
      run(async () => {
        const r = await addAdjustmentAction({ who, ...form, reverses: null, request });
        setMessage(r.ok ? { ok: true, text: "Adjustment added" } : { ok: false, text: r.error });
        if (r.ok) { setForm({ ...form, amount: "", reason: "" }); setRequest(crypto.randomUUID()); router.refresh(); }
      });
    }}>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <FieldLabel label="Type">
          <select value={form.kind} onChange={(e) => set({ kind: e.target.value as "bonus" | "correction" })} className={fieldControlClass()}>
            <option value="bonus">Bonus</option>
            <option value="correction">Correction, up or down</option>
          </select>
        </FieldLabel>
        <FieldLabel label={currencies.length > 1 ? "Amount" : `Amount (${form.currency.toUpperCase()})`} required hint={form.kind === "correction" ? "Use a minus sign to take money back." : undefined}>
          <input inputMode="text" autoComplete="off" required value={form.amount} onChange={(e) => set({ amount: e.target.value })} className={fieldControlClass()} />
        </FieldLabel>
        {currencies.length > 1 && (
          <FieldLabel label="Currency">
            <select value={form.currency} onChange={(e) => set({ currency: e.target.value as Currency })} className={fieldControlClass()}>{currencies.map((c) => <option key={c} value={c}>{c.toUpperCase()}</option>)}</select>
          </FieldLabel>
        )}
        <FieldLabel label="Date" required><input type="date" required max={today} value={form.on} onChange={(e) => set({ on: e.target.value })} className={fieldControlClass()} /></FieldLabel>
      </div>
      <FieldLabel label="Reason" required hint="Shows on the statement. Leave out client names.">
        <input required maxLength={500} autoComplete="off" value={form.reason} onChange={(e) => set({ reason: e.target.value })} className={fieldControlClass()} />
      </FieldLabel>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" pending={pending} busyLabel="Adding…">Add adjustment</Button>
        {message && <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-sm text-fg-muted" : "text-sm text-danger-fg"}>{message.text}</p>}
      </div>
    </form>
  );
}

export function UndoAdjustment({ who, currency, kind, cents, on, id }: { who: string; currency: Currency; kind: "bonus" | "correction"; cents: number; on: string; id: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [request] = useState(() => crypto.randomUUID());
  const [pending, run] = useTransition();
  return (
    <div>
      <Button size="sm" onClick={() => { setError(null); setOpen(true); }}>Undo adjustment</Button>
      <ConfirmDialog open={open} title="Undo this adjustment?" description="Hone adds the opposite amount today. Both stay in the history." confirmLabel="Undo adjustment" busyLabel="Undoing…" pending={pending} error={error} onCancel={() => setOpen(false)}
        onConfirm={() => run(async () => {
          const r = await addAdjustmentAction({ who, currency, kind, amount: moneyText(-cents), on, reason, reverses: id, request });
          if (r.ok) { setOpen(false); router.refresh(); } else setError(r.error);
        })}>
        <FieldLabel label="Reason" required><input maxLength={500} autoComplete="off" value={reason} onChange={(e) => setReason(e.target.value)} className={fieldControlClass()} /></FieldLabel>
      </ConfirmDialog>
    </div>
  );
}

const PAY_NOTE = "Pay the practitioner outside Hone, then mark it here. Hone doesn't send any money.";

function PaidFields({ today, paidOn, setPaidOn, method, setMethod }: { today: string; paidOn: string; setPaidOn: (x: string) => void; method: PaymentMethod; setMethod: (x: PaymentMethod) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FieldLabel label="Paid on" required><input type="date" required max={today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} className={fieldControlClass()} /></FieldLabel>
      <FieldLabel label="Paid by">
        <select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)} className={fieldControlClass()}>
          {(Object.keys(PAID_BY_LABEL) as PaymentMethod[]).map((m) => <option key={m} value={m}>{PAID_BY_LABEL[m]}</option>)}
        </select>
      </FieldLabel>
    </div>
  );
}

export type OpenPeriod = { who: string; currency: Currency; start: string; end: string; fingerprint: string; due: number; early: boolean };

// Constraint: an open period is made final before it is marked as paid, so what was paid can't change afterwards.
export function MarkPaid({ statement, period, name, amount, label, today, primary = true }: { statement?: string; period?: OpenPeriod; name: string; amount: string; label: string; today: string; primary?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [paidOn, setPaidOn] = useState(today);
  const [method, setMethod] = useState<PaymentMethod>("e_transfer");
  const [final, setFinal] = useState(statement ?? null);
  const [error, setError] = useState<string | null>(null);
  const [requests] = useState(() => ({ final: crypto.randomUUID(), paid: crypto.randomUUID() }));
  const [pending, run] = useTransition();
  const close = () => { setOpen(false); if (final && !statement) router.refresh(); };
  return (
    <div className="print:hidden">
      <Button variant={primary ? "primary" : "secondary"} onClick={() => { setError(null); setOpen(true); }}>Mark {amount} as paid</Button>
      <ConfirmDialog
        open={open} title={`Mark ${amount} as paid to ${name}?`}
        description={`${label}. ${PAY_NOTE}${period ? ` This makes the statement final, so later refunds and changes go into the next one.${period.early ? " The pay period hasn't ended yet, so anything after today does too." : ""}` : ""}`}
        confirmLabel="Mark as paid" busyLabel="Saving…" pending={pending} error={error} onCancel={close}
        onConfirm={() => run(async () => {
          setError(null);
          if (!isDay(paidOn) || paidOn > today) { setError("Enter the day you paid. It can't be in the future."); return; }
          let id = final;
          if (!id && period) {
            const f = await finalizeStatementAction({ who: period.who, currency: period.currency, start: period.start, end: period.end, fingerprint: period.fingerprint, due: period.due, request: requests.final });
            if (!f.ok) { setError(f.error); return; }
            id = f.id;
            setFinal(id);
          }
          if (!id) return;
          const r = await recordPaymentAction(id, paidOn, method, requests.paid);
          if (r.ok) { setOpen(false); router.refresh(); } else setError(r.error);
        })}
      >
        <PaidFields today={today} paidOn={paidOn} setPaidOn={(x) => { setError(null); setPaidOn(x); }} method={method} setMethod={(x) => { setError(null); setMethod(x); }} />
      </ConfirmDialog>
    </div>
  );
}

export function RemovePayment({ payment }: { payment: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  return (
    <div className="print:hidden">
      <Button size="sm" onClick={() => { setError(null); setOpen(true); }}>Mark as not paid</Button>
      <ConfirmDialog open={open} title="Mark this statement as not paid?" description="Use this if the payment was marked by mistake. The reason stays in the history." confirmLabel="Mark as not paid" busyLabel="Saving…" pending={pending} error={error} onCancel={() => setOpen(false)}
        onConfirm={() => run(async () => {
          const r = await voidPaymentAction(payment, reason);
          if (r.ok) { setOpen(false); router.refresh(); } else setError(r.error);
        })}>
        <FieldLabel label="Reason" required><input maxLength={500} autoComplete="off" value={reason} onChange={(e) => setReason(e.target.value)} className={fieldControlClass()} /></FieldLabel>
      </ConfirmDialog>
    </div>
  );
}
