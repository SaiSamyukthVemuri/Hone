"use client";

import { useState } from "react";

import { setVisitInsuranceAction } from "@/app/(app)/insurance/actions";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { wholeFrom } from "@/lib/insurance/input";
import { SaveForm } from "./save-form";

export type Choice = { id: string; label: string };
export function VisitInsuranceForm({ visit, revision, initial, cases, approvals, unit }: {
  visit: string; revision: number | null; initial: { case_id: string; second_case_id: string; authorization_id: string; uses: string }; cases: Choice[]; approvals: (Choice & { case_id: string })[]; unit: string | null;
}) {
  const [f, setF] = useState(initial);
  const mine = approvals.filter((a) => a.case_id === f.case_id);
  return (
    <SaveForm testId="visit-insurance-form" onSave={() => {
      const uses = wholeFrom(f.uses, 1000);
      if (uses === undefined) return Promise.resolve({ ok: false as const, error: "Enter a whole number for what this visit uses." });
      return setVisitInsuranceAction({ visit, revision, data: f.case_id ? { coverage: "insurance", ...f, authorization_id: mine.some((a) => a.id === f.authorization_id) ? f.authorization_id : "", uses } : { coverage: "self_pay" } });
    }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FieldLabel label="Who pays"><select value={f.case_id} onChange={(e) => setF({ ...f, case_id: e.target.value, second_case_id: f.second_case_id === e.target.value ? "" : f.second_case_id })} className={fieldControlClass()}><option value="">The client pays</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></FieldLabel>
        {f.case_id && cases.length > 1 && <FieldLabel label="Second insurance"><select value={f.second_case_id} onChange={(e) => setF({ ...f, second_case_id: e.target.value })} className={fieldControlClass()}><option value="">None</option>{cases.filter((c) => c.id !== f.case_id).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></FieldLabel>}
        {f.case_id && mine.length > 0 && <FieldLabel label="Approval"><select value={f.authorization_id} onChange={(e) => setF({ ...f, authorization_id: e.target.value })} className={fieldControlClass()}><option value="">None</option>{mine.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></FieldLabel>}
        {f.case_id && f.authorization_id && <FieldLabel label={`Uses (${unit ?? "units"})`} hint={unit === "units" ? "The units this visit uses." : "Leave empty for one visit, or the minutes on the chart."}><input inputMode="numeric" value={f.uses} onChange={(e) => setF({ ...f, uses: e.target.value })} className={fieldControlClass()} /></FieldLabel>}
      </div>
    </SaveForm>
  );
}
