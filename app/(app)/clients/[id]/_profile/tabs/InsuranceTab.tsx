import Link from "next/link";

import { ApprovalForm, CaseForm, CheckForm, RemoveDocument, UploadForm } from "@/components/insurance/client-forms";
import { KeepSaved, More } from "@/components/insurance/save-form";
import { approvalLabel, caseLabel } from "@/components/insurance/visit-card";
import { ProfileKeyValue, ProfilePanel } from "@/components/profile-panel";
import { StatusPill } from "@/components/ui/status-pill";
import { formatLocalDateLabel, localDateString, todayInTz } from "@/lib/booking/tz";
import { moneyLabel } from "@/lib/insurance/input";
import { loadClientInsurance, loadCountry, loadSettings, loadVisits, type InsuranceAccess } from "@/lib/insurance/server";
import { addDays, policyWord } from "@/lib/insurance/status";
import { DOCUMENT_KIND, INSURANCE_SETTINGS_PATH, TREATMENT_ANSWER, UNIT } from "@/lib/insurance/words";

const day = (d: string | null) => (d ? formatLocalDateLabel(d) : null);
const range = (a: string | null, b: string | null) => (a || b ? [day(a) ?? "Any date", b ? day(b) : "no end date"].join(" to ") : "Not recorded");
const LINK = "inline-flex min-h-[44px] items-center underline underline-offset-2";

export async function InsuranceTab({ studio, clientId, access, names }: { studio: { id: string; timezone: string }; clientId: string; access: InsuranceAccess; names: ReadonlyMap<string, string> }) {
  const today = todayInTz(studio.timezone);
  const [data, place, settings, visits] = await Promise.all([
    loadClientInsurance(studio.id, clientId), loadCountry(studio.id), access.role === "owner" ? loadSettings(studio.id) : null,
    loadVisits(studio.id, { from: addDays(today, -400), to: addDays(today, 200), client: clientId }),
  ]);
  const currency = place?.currency ?? null;
  const live = data.cases.filter((c) => !c.archived_at), old = data.cases.filter((c) => c.archived_at);
  const payers = data.payers.filter((p) => !p.archived_at);
  const next = visits.find((v) => v.on >= today && v.status === "confirmed");
  if (payers.length === 0 && data.cases.length === 0 && data.documents.length === 0) {
    return <ProfilePanel title="Insurance" testId="insurance-tab"><p className="text-sm text-fg-muted">{access.role === "owner" ? <>Add the insurers you work with first. <Link className={LINK} href={INSURANCE_SETTINGS_PATH}>Insurance settings</Link></> : "The studio owner hasn't added any insurers yet."}</p></ProfilePanel>;
  }
  return (
    <div className="flex flex-col gap-4" data-testid="insurance-tab">
      {access.role === "owner" && data.cases.length > 0 && <p className="text-sm"><Link className={LINK} href={`/insurance/superbill/${clientId}`}>Superbill</Link></p>}
      {next && next.state.step !== "none" && <p role="status" className="rounded-lg border border-line bg-warning-surface px-4 py-3 text-sm text-warning-fg">{`Next visit, ${formatLocalDateLabel(next.on)}: ${next.state.why}`}</p>}
      {live.map((c) => {
        const last = data.checks.find((k) => k.case_id === c.id);
        const on = last ? localDateString(new Date(last.checked_at), studio.timezone) : null;
        const state = policyWord(last && on ? { result: last.result, treatment: last.treatment, on, next_check_on: last.next_check_on } : null, today, settings?.check_every_days ?? visits[0]?.check_every_days ?? 30);
        const approvals = data.approvals.filter((a) => a.case_id === c.id && !a.archived_at);
        return (
          <ProfilePanel key={c.id} testId="insurance-case" title={payers.concat(data.payers).find((p) => p.id === c.payer_id)?.name ?? "Insurer"} description={c.rank === "secondary" ? "Pays second" : undefined}
            action={<StatusPill tone={state.tone} className="mt-3">{state.word}</StatusPill>}>
            <dl className="flex max-w-xl flex-col gap-2">
              <ProfileKeyValue label="Member number">{c.details.member_id ?? "Missing"}</ProfileKeyValue>
              <ProfileKeyValue label="Coverage">{range(c.starts_on, c.ends_on)}</ProfileKeyValue>
              {c.copay_minor !== null && <ProfileKeyValue label="Copay">{moneyLabel(c.copay_minor, c.amounts_in)}</ProfileKeyValue>}
              {last && on && <ProfileKeyValue label="Last check">{[formatLocalDateLabel(on), names.get(last.recorded_by), last.source === "simulated" ? "Simulated" : last.details.source, TREATMENT_ANSWER[last.treatment]].filter(Boolean).join(", ")}</ProfileKeyValue>}
              {last?.details.limits && <ProfileKeyValue label="Limits">{last.details.limits}</ProfileKeyValue>}
              {approvals.map((a) => {
                const use = visits.find((v) => v.approval?.id === a.id)?.approval;
                const used = use?.used ?? a.used_before, booked = use?.booked ?? 0;
                return <ProfileKeyValue key={a.id} label={approvalLabel(a)}>{a.approved === null ? range(a.starts_on, a.ends_on) : `${Math.max(0, a.approved - used - booked)} of ${a.approved} ${UNIT[a.unit]} left, ${used} used, ${booked} booked`}</ProfileKeyValue>;
              })}
            </dl>
            <div className="mt-2 flex flex-col">
              <More label="Record a check"><CheckForm cases={[c.id]} /></More>
              {approvals.map((a) => <More key={`${a.id}${a.revision}`} label={`Edit ${approvalLabel(a).replace(/^A/, "a")}`}><ApprovalForm caseId={c.id} row={a} /></More>)}
              <More label="Add an approval"><ApprovalForm caseId={c.id} /></More>
              <More label="Edit insurance"><KeepSaved><CaseForm key={c.revision} clientId={clientId} payers={data.payers} row={c} currency={currency} today={today} /></KeepSaved></More>
              <More label="Replace with new insurance"><CaseForm clientId={clientId} payers={payers} replaces={c} currency={currency} today={today} /></More>
            </div>
          </ProfilePanel>
        );
      })}
      <ProfilePanel title={live.length ? "Add more insurance" : "Add insurance"}><More label="New insurance" open={live.length === 0}><CaseForm clientId={clientId} payers={payers} currency={currency} today={today} /></More></ProfilePanel>
      <ProfilePanel title="Documents" description="Private to your studio. Each time someone opens one, Hone notes it.">
        {data.documents.length > 0 && (
          <ul className="divide-y divide-line text-sm" data-testid="insurance-documents">
            {data.documents.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-3 py-1">
                <a href={`/insurance/documents/${d.id}`} target="_blank" rel="noopener noreferrer" className={`${LINK} min-w-0 break-all`}>{d.file_name}</a>
                <span className="text-fg-muted">{DOCUMENT_KIND[d.kind]}</span>
                {d.expires_on && <StatusPill tone={d.expires_on < today ? "warning" : "neutral"}>{d.expires_on < today ? "Expired" : `Expires ${formatLocalDateLabel(d.expires_on)}`}</StatusPill>}
                {access.role === "owner" && <span className="ml-auto"><RemoveDocument id={d.id} name={d.file_name} /></span>}
              </li>
            ))}
          </ul>
        )}
        <More label="Add a document" open={data.documents.length === 0 && live.length > 0}>
          <UploadForm clientId={clientId} cases={live.map((c) => ({ id: c.id, label: caseLabel(c, data.payers) }))} approvals={data.approvals.filter((a) => !a.archived_at).map((a) => ({ id: a.id, case_id: a.case_id, label: approvalLabel(a) }))} />
        </More>
      </ProfilePanel>
      {old.length > 0 && (
        <ProfilePanel title="Archived insurance">
          <ul className="flex flex-col gap-1 text-sm text-fg-muted">{old.map((c) => <li key={c.id}>{`${caseLabel(c, data.payers)}: ${range(c.starts_on, c.ends_on)}`}</li>)}</ul>
        </ProfilePanel>
      )}
    </div>
  );
}
