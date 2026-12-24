"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { SwitchRow } from "@/components/ui/switch";
import type { PeriodKind } from "@/lib/commissions/periods";
import { PERIOD_KIND_LABEL } from "@/lib/commissions/words";
import { saveCommissionSettingsAction, type SettingsInput } from "./actions";

export function SettingsForm({ initial, first, startLocked }: { initial: SettingsInput; first: boolean; startLocked: boolean }) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const set = (x: Partial<SettingsInput>) => { setMessage(null); setForm({ ...form, ...x }); };
  const needsAnchor = form.periodKind === "week" || form.periodKind === "two_weeks";

  function save() {
    start(async () => {
      const r = await saveCommissionSettingsAction({ ...form, enabled: first ? true : form.enabled });
      setMessage(r.ok ? { ok: true, text: "Saved" } : { ok: false, text: r.error });
      if (r.ok) router.refresh();
    });
  }
  return (
    <form data-testid="commission-settings-form" className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
      {!first && <SwitchRow label="Track commissions" description="Turning this off hides commissions. Nothing is deleted." checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <FieldLabel label="Count visits from" required hint={startLocked ? "This can't change once a statement is final." : "Visits before this day are left out."}>
          <input type="date" required disabled={startLocked} value={form.tracksFrom} onChange={(e) => set({ tracksFrom: e.target.value })} className={fieldControlClass()} />
        </FieldLabel>
        <FieldLabel label="Pay period" hint="Each statement covers one pay period.">
          <select value={form.periodKind} onChange={(e) => set({ periodKind: e.target.value as PeriodKind })} className={fieldControlClass()}>
            {(Object.keys(PERIOD_KIND_LABEL) as PeriodKind[]).map((k) => <option key={k} value={k}>{PERIOD_KIND_LABEL[k]}</option>)}
          </select>
        </FieldLabel>
        {needsAnchor && (
          <FieldLabel label="First day of any pay period" required hint="The others are counted from this day.">
            <input type="date" required value={form.anchor} onChange={(e) => set({ anchor: e.target.value })} className={fieldControlClass()} />
          </FieldLabel>
        )}
      </div>
      <SwitchRow label="Practitioners can see their own earnings" description="Each person sees only their own amounts and statements. Front desk staff never see commissions." checked={form.practitionerAccess} onChange={(e) => set({ practitionerAccess: e.target.checked })} />
      {first && <p className="text-sm text-fg-muted">You start with no commission on your own treatments. You can change that after this.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant={first ? "primary" : "secondary"} pending={pending} busyLabel="Saving…">{first ? "Turn on commissions" : "Save"}</Button>
        {message && <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-sm text-fg-muted" : "text-sm text-danger-fg"}>{message.text}</p>}
      </div>
    </form>
  );
}
