import Link from "next/link";
import { notFound } from "next/navigation";

import { ClaimSteps, LinesForm, PaymentForm, PlayInsurer, PrepareClaim, ReviewCredit, TakeBack } from "@/components/insurance/claim-forms";
import { Facts, MoneyFacts, Section } from "@/components/insurance/parts";
import { More } from "@/components/insurance/save-form";
import { PageHeader } from "@/components/ui/page-header";
import { ClaimHistory, ClaimReview } from "@/components/insurance/claim-review";
import { formatLocalDateLabel, formatTimeForStudio, localDateString, resolveTimeFormat } from "@/lib/booking/tz";
import { canPay, claimName, lineText, MISSING, STEPS, type Claim, type Step } from "@/lib/insurance/claims";
import { loadClaim } from "@/lib/insurance/claims-server";
import { simulatorOn } from "@/lib/insurance/clearinghouse/server";
import { isUuid, moneyLabel } from "@/lib/insurance/input";
import { loadClientNames } from "@/lib/insurance/names";
import { loadPractitionerNames, ownerInsurance } from "@/lib/insurance/page";
import { loadSettings, loadVisits } from "@/lib/insurance/server";
import { SUBMIT_BY, type SubmitBy } from "@/lib/insurance/words";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export const dynamic = "force-dynamic";
export const metadata = { title: "Claim" };

const MAIN: Partial<Record<Claim["status"], Step>> = { ready: "submitted", rejected: "corrected", denied: "corrected" };

export default async function ClaimPage({ params }: { params: Promise<{ id: string }> }) {
  const { studio, today } = await ownerInsurance(await requirePractitionerWithStudio());
  const { id } = await params;
  const page = isUuid(id) ? await loadClaim(studio.id, id) : null;
  if (!page) notFound();
  const { claim: c, versions, others, events } = page;
  const [names, team, settings, [visit]] = await Promise.all([loadClientNames(studio.id, [c.client_id]), loadPractitionerNames(studio.id), loadSettings(studio.id), loadVisits(studio.id, { from: c.service_on, to: c.service_on, visit: c.appointment_id })]);
  const m = (n: number) => moneyLabel(n, c.money_currency);
  const s = c.snapshot, head = { id: c.id, revision: c.revision };
  const editable = c.status === "draft" || c.status === "ready";
  const latest = versions.at(-1);
  const at = { chart: `/calendar/${c.appointment_id}`, insurance: `/clients/${c.client_id}?tab=insurance`, client: `/clients/${c.client_id}/edit`, settings: "/settings/insurance", claim: "#lines" };
  const credit = c.payments.find((p) => !p.reversed_at && p.credit_minor > 0 && !p.credit_reviewed_at);
  const format = resolveTimeFormat(studio);
  const when = (iso: string) => `${formatLocalDateLabel(localDateString(new Date(iso), studio.timezone))}, ${formatTimeForStudio(new Date(iso), studio.timezone, format)}`;
  const second = visit?.second_case_id && visit.second_case_id !== c.case_id && !others.some((o) => o.case_id === visit.second_case_id) ? visit.second_case_id : null;
  return (
    <div className="flex flex-col gap-6">
      <Link href="/insurance/claims" className="inline-flex min-h-[44px] w-fit items-center text-sm text-fg-muted underline underline-offset-4">Back to claims</Link>
      <PageHeader title={names.get(c.client_id) ?? "Client"} description={[claimName(c), formatLocalDateLabel(c.service_on), s.payer.name].join(", ")} />
      <ClaimReview claim={c} events={events}>
        {c.status === "corrected" && latest && latest.id !== c.id && (
          <Link className="inline-flex min-h-11 items-center underline underline-offset-2" href={`/insurance/claims/${latest.id}`}>Open the corrected claim</Link>
        )}
        {editable && c.missing.length > 0 && (
          <div><p className="text-fg-muted">Save the claim after updating these details.</p>
            <ul className="mt-2 flex flex-col">{c.missing.map((k) => <li key={k}><Link href={at[MISSING[k]?.at ?? "claim"]} className="inline-flex min-h-[44px] items-center underline underline-offset-2">{MISSING[k]?.text ?? "Review claim details"}</Link></li>)}</ul></div>
        )}
        {c.status === "submitted" && (
          <div className="flex flex-col gap-1 text-fg-muted">
            <p>{[c.submitted_on && formatLocalDateLabel(c.submitted_on), c.submitted_by && SUBMIT_BY[c.submitted_by as SubmitBy], c.reference].filter(Boolean).join(", ")}</p>
            <p>Hone doesn&apos;t send claims itself.</p>
          </div>
        )}
        {c.status !== "corrected" && <ClaimSteps key={c.revision} claim={head} steps={STEPS[c.status].filter((x) => x !== "ready" || c.missing.length === 0)} main={c.status === "draft" && c.missing.length === 0 ? "ready" : MAIN[c.status]} today={today} submitBy={settings?.submit_by ?? "office_ally"} share={c.client_minor} />}
        {simulatorOn() && ["ready", "submitted", "pending"].includes(c.status) && <PlayInsurer id={c.id} sent={c.status !== "ready"} />}
      </ClaimReview>

      <Section title="Money for this visit" testId="claim-money">
        <MoneyFacts split={c.split} currency={c.money_currency} />
        {c.expected_minor !== null && c.split.insurer === 0 && <p className="text-fg-muted">You expect {m(c.expected_minor)} from the insurer. It isn&apos;t counted until it arrives.</p>}
        {c.split.unassigned > 0 && !c.selfPay && c.status !== "corrected" && (
          <p>{c.status === "closed" ? "Reopen the claim to record the client's share, or change the visit to self-pay." : "Set the client's share, record a write-off, or correct the claim."}</p>
        )}
        {c.payments.length > 0 && (
          <ul className="flex flex-col gap-4" data-testid="insurance-payments">
            {c.payments.map((p) => (
              <li key={p.id} id={p.id === credit?.id ? "insurance-payments" : undefined} tabIndex={p.id === credit?.id ? -1 : undefined} className="flex scroll-mt-20 flex-col gap-1">
                <span className="flex flex-wrap items-center justify-between gap-2"><span className={p.reversed_at ? "line-through" : undefined}>{`${m(p.paid_minor)} received ${formatLocalDateLabel(p.received_on)}, ${p.reference}`}</span>{!p.reversed_at && <TakeBack id={p.id} />}</span>
                {p.written_off_minor > 0 && <span className="text-fg-muted">{`${m(p.written_off_minor)} written off`}</span>}
                {p.credit_minor > 0 && <span className="flex flex-wrap items-center gap-2 text-fg-muted">{`${m(p.credit_minor)} was more than the visit owed.`}{p.credit_note ? ` ${p.credit_note}` : p.reversed_at ? null : <ReviewCredit id={p.id} />}</span>}
                {p.reversed_at && <span className="text-fg-muted">{`Taken back: ${p.reverse_reason}`}</span>}
              </li>
            ))}
          </ul>
        )}
        {canPay(c.status) && <More label="Record what the insurer paid" open={c.status === "pending"}><PaymentForm claim={c.id} today={today} open={m(c.split.open)} share={c.client_minor} currency={c.money_currency} /></More>}
        <Link href={`/calendar/${c.appointment_id}`} className="inline-flex min-h-[44px] w-fit items-center underline underline-offset-2">Open the visit to take a client payment</Link>
      </Section>

      <div id="lines"><Section title="Claim details" testId="claim-details">
        {editable ? <LinesForm key={c.revision} claim={head} lines={c.lines} charge={c.charge_minor} expected={c.expected_minor} currency={c.money_currency} />
          : <Facts rows={[...c.lines.map((l, i) => [`Service ${i + 1}`, lineText(l)] as const), ["Claim amount", c.charge_minor === c.split.charge ? null : m(c.charge_minor)]]} />}
        <Facts rows={[
          ["Visit", `${s.visit.starts} to ${s.visit.ends}`], ["Charted time", s.chart?.minutes ? `${s.chart.minutes} minutes` : null], ["Areas", s.chart?.areas?.join(", ")], ["Service", s.visit.service],
          ["Practitioner", s.practitioner.name_on_claims ?? s.practitioner.name], ["Member number", s.insurance.member_id], ["Approval", s.approval?.number], ["Recorded diagnosis", s.diagnoses.map((d) => [d.code, d.text].filter(Boolean).join(" ")).join("; ")],
        ]} />
        <Link href={`/insurance/superbill/${c.client_id}?from=${c.service_on}&to=${c.service_on}`} className="inline-flex min-h-[44px] w-fit items-center underline underline-offset-2">Superbill for this visit</Link>
        {second && <PrepareClaim visit={c.appointment_id} day={c.service_on} caseId={second} label="Prepare the second insurance's claim" />}
        {others.map((o) => <Link key={o.id} href={`/insurance/claims/${o.id}`} className="inline-flex min-h-[44px] w-fit items-center underline underline-offset-2">{`${claimName(o)}, ${o.snapshot.payer.name}`}</Link>)}
      </Section></div>

      <ClaimHistory events={events} versions={versions} current={c} team={team} when={when} />
    </div>
  );
}
