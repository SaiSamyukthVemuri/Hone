import Link from "next/link";

import { StatusPill } from "@/components/ui/status-pill";
import { claimLabel } from "@/lib/insurance/claims";
import { loadVisitClaims } from "@/lib/insurance/claims-server";
import { insuranceAccess, loadClientInsurance, loadVisits, type Approval, type InsuranceCase, type Payer } from "@/lib/insurance/server";
import { UNIT } from "@/lib/insurance/words";
import { PrepareClaim } from "./claim-forms";
import { KeepSaved, More } from "./save-form";
import { VisitInsuranceForm } from "./visit-form";

export const caseLabel = (c: InsuranceCase, payers: Payer[]) => `${payers.find((p) => p.id === c.payer_id)?.name ?? "Insurer"}${c.rank === "secondary" ? ", second" : ""}${c.starts_on ? `, from ${c.starts_on}` : ""}`;
export const approvalLabel = (a: Approval) => [a.number ? `Approval ${a.number}` : "Approval", a.ends_on ? `ends ${a.ends_on}` : null].filter(Boolean).join(", ");

export async function VisitInsurance({ studioId, visitId, clientId, day }: { studioId: string; visitId: string; clientId: string | null; day: string }) {
  if (!clientId) return null;
  const access = await insuranceAccess(studioId);
  if (!access.enabled) return null;
  const owner = access.role === "owner";
  const [[v], data, claims] = await Promise.all([loadVisits(studioId, { from: day, to: day, visit: visitId }), loadClientInsurance(studioId, clientId), owner ? loadVisitClaims(studioId, visitId) : []]);
  const unclaimed = owner && v?.status === "completed" && v.coverage === "insurance" && v.case && !claims.some((c) => c.case_id === v.case?.id) ? v.case.id : null;
  if (!v && data.cases.length === 0) return null;
  const usable = data.cases.filter((c) => !c.archived_at || c.id === v?.case?.id || c.id === v?.second_case_id);
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-5 text-sm" data-testid="visit-insurance">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium text-fg">Insurance</h2>
        {v && <StatusPill tone={v.state.tone}>{v.state.word}</StatusPill>}
        <Link href={`/clients/${clientId}?tab=insurance`} className="ml-auto inline-flex min-h-[44px] items-center underline underline-offset-2">Open client insurance</Link>
      </div>
      {v && <p className="text-fg-muted">{[v.case?.payer, v.state.why].filter(Boolean).join(". ")}</p>}
      {v?.approval?.approved ? <p className="text-fg-muted">{`${v.approval.used} of ${v.approval.approved} ${UNIT[v.approval.unit]} used, ${v.approval.booked} booked.`}</p> : null}
      {claims.map((c) => {
        const label = claimLabel(c, c.split);
        return <p key={c.id} className="flex flex-wrap items-center gap-3"><Link href={`/insurance/claims/${c.id}`} className="inline-flex min-h-[44px] items-center underline underline-offset-2">{`Claim ${c.number}`}</Link><StatusPill tone={label.tone}>{label.word}</StatusPill></p>;
      })}
      {unclaimed && <div><PrepareClaim visit={visitId} day={day} caseId={unclaimed} /></div>}
      <More label="Change for this visit"><KeepSaved>
        <VisitInsuranceForm key={v?.revision ?? 0} visit={visitId} revision={v?.revision ?? null} cases={usable.map((c) => ({ id: c.id, label: caseLabel(c, data.payers) }))}
          approvals={data.approvals.filter((a) => !a.archived_at || a.id === v?.approval?.id).map((a) => ({ id: a.id, case_id: a.case_id, label: approvalLabel(a) }))} unit={v?.approval ? UNIT[v.approval.unit] : null}
          initial={{ case_id: v?.case?.id ?? "", second_case_id: v?.second_case_id ?? "", authorization_id: v?.approval?.id ?? "", uses: v?.uses === null || v?.uses === undefined ? "" : String(v.uses) }} />
      </KeepSaved></More>
    </section>
  );
}
