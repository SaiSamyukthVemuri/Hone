"use client";

import { useState } from "react";

import { saveInsuranceAction, saveInsuranceSettingsAction } from "@/app/(app)/insurance/actions";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { SwitchRow } from "@/components/ui/switch";
import { texts } from "@/lib/insurance/input";
import type { Code, InsuranceSettings, Payer } from "@/lib/insurance/server";
import { SUBMIT_BY, practiceFields, practitionerFields, type Country, type SubmitBy } from "@/lib/insurance/words";
import { More, SaveForm, TextFields } from "./save-form";

export function InsuranceSettingsForm({ initial, country, services }: { initial: InsuranceSettings | null; country: Country; services: { id: string; name: string }[] }) {
  const [f, setF] = useState({
    enabled: initial?.enabled ?? false, practitioner_access: initial?.practitioner_access ?? false, practice: initial?.practice ?? {}, codes: initial?.codes ?? [],
    track_approvals: initial?.track_approvals ?? true, check_every_days: String(initial?.check_every_days ?? 30), submit_by: initial?.submit_by ?? (country === "US" ? "office_ally" : "client") as SubmitBy,
  });
  const set = (x: Partial<typeof f>) => setF({ ...f, ...x });
  const code = (i: number, x: Partial<Code>) => set({ codes: f.codes.map((c, n) => (n === i ? { ...c, ...x } : c)) });
  const save = () => {
    const days = Number(f.check_every_days);
    if (!Number.isInteger(days) || days < 1 || days > 366) return Promise.resolve({ ok: false as const, error: "Check again after must be between 1 and 366 days." });
    const codes = f.codes.map((c) => texts(c as Record<string, string>)).filter((c) => c.code || c.text);
    return saveInsuranceSettingsAction({ revision: initial?.revision ?? null, data: { ...f, practice: texts(f.practice), codes, check_every_days: days } });
  };
  return (
    <SaveForm onSave={save} testId="insurance-settings">
      <SwitchRow label="Use insurance in this studio" description="Off hides every insurance screen. Nothing is deleted." checked={f.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
      {(f.enabled || initial) && (
        <>
          <SwitchRow label="Practitioners can see and add client insurance" description="Claims, payments and these settings stay with you." checked={f.practitioner_access} onChange={(e) => set({ practitioner_access: e.target.checked })} />
          <SwitchRow label="Track approvals" description="Warn when approved visits run out or an approval ends." checked={f.track_approvals} onChange={(e) => set({ track_approvals: e.target.checked })} />
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldLabel label="Check eligibility again after (days)"><input inputMode="numeric" value={f.check_every_days} onChange={(e) => set({ check_every_days: e.target.value })} className={fieldControlClass()} /></FieldLabel>
            <FieldLabel label="How you usually send claims" hint="Hone prepares claims. It doesn't send them.">
              <select value={f.submit_by} onChange={(e) => set({ submit_by: e.target.value as SubmitBy })} className={fieldControlClass()}>{Object.entries(SUBMIT_BY).filter(([k]) => country === "US" || k !== "office_ally" || f.submit_by === k).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            </FieldLabel>
          </div>
          <More label="Billing details" open={!initial}><TextFields fields={practiceFields(country)} value={f.practice} onChange={(practice) => set({ practice })} /></More>
          <More label="Procedure codes" open={f.codes.length > 0}>
            <p className="text-sm text-fg-muted">Add the codes you and your insurers use. Hone never picks one for you.</p>
            {f.codes.map((c, i) => (
              <div key={i} className="grid items-end gap-3 sm:grid-cols-[8rem_1fr_1fr_8rem_auto]">
                <FieldLabel label="Code"><input value={c.code ?? ""} onChange={(e) => code(i, { code: e.target.value })} className={fieldControlClass()} /></FieldLabel>
                <FieldLabel label="Description"><input value={c.text ?? ""} onChange={(e) => code(i, { text: e.target.value })} className={fieldControlClass()} /></FieldLabel>
                <FieldLabel label="Service">
                  <select value={c.service_id ?? ""} onChange={(e) => code(i, { service_id: e.target.value })} className={fieldControlClass()}><option value="">Every service</option>{services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                </FieldLabel>
                <FieldLabel label="Minutes per unit"><input inputMode="numeric" value={c.minutes ?? ""} onChange={(e) => code(i, { minutes: e.target.value })} className={fieldControlClass()} /></FieldLabel>
                <Button variant="quiet" onClick={() => set({ codes: f.codes.filter((_, n) => n !== i) })}>Remove</Button>
              </div>
            ))}
            {f.codes.length < 12 && <div><Button onClick={() => set({ codes: [...f.codes, {}] })}>Add a code</Button></div>}
          </More>
        </>
      )}
    </SaveForm>
  );
}

const PAYER_FIELDS = [
  { key: "payer_code", label: "Payer ID", hint: "The number your claim service uses for this insurer." },
  { key: "phone", label: "Phone" }, { key: "website", label: "Website" }, { key: "address", label: "Claims address" },
  { key: "notes", label: "Notes", type: "textarea" as const, wide: true },
];
export function PayerForm({ payer, onDone }: { payer?: Payer; onDone?: () => void }) {
  const [id, setId] = useState(() => payer?.id ?? crypto.randomUUID());
  const [name, setName] = useState(payer?.name ?? "");
  const [details, setDetails] = useState(payer?.details ?? {});
  const save = (archived: boolean) => saveInsuranceAction("payer", { id, revision: payer?.revision ?? null, data: { name, details: texts(details), archived } });
  return (
    <SaveForm testId="payer-form" label={payer?.archived_at ? "Use again" : payer ? "Save" : "Add insurer"} onSave={() => (name.trim() === "" ? Promise.resolve({ ok: false as const, error: "Enter the insurer's name." }) : save(false))}
      onDone={() => { if (!payer) { setName(""); setDetails({}); setId(crypto.randomUUID()); } onDone?.(); }}
      extra={payer && !payer.archived_at ? <Button variant="quiet" onClick={() => void save(true).then((r) => { if (r.ok) window.location.reload(); })}>Stop using</Button> : undefined}>
      <FieldLabel label="Insurer" required><input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} className={fieldControlClass()} /></FieldLabel>
      <More label="Contact and claim details"><TextFields fields={PAYER_FIELDS} value={details} onChange={setDetails} /></More>
    </SaveForm>
  );
}
export function ProviderForm({ id, country, details: first, revision }: { id: string; country: Country; details: Record<string, string>; revision: number | null }) {
  const [details, setDetails] = useState(first);
  return (
    <SaveForm onSave={() => saveInsuranceAction("practitioner", { id, revision, data: { details: texts(details) } })}>
      <TextFields fields={practitionerFields(country)} value={details} onChange={setDetails} />
    </SaveForm>
  );
}
