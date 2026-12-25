import Link from "next/link";

import { PrepareAll } from "@/components/insurance/claim-forms";
import { ReadyClaims, SentForm } from "@/components/insurance/month-end";
import { InsuranceNav } from "@/components/insurance/nav";
import { Section } from "@/components/insurance/parts";
import { More } from "@/components/insurance/save-form";
import { PendingGetForm, PendingSubmit } from "@/components/pending-get-form";
import { buttonClasses } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { formatLocalDateLabel } from "@/lib/booking/tz";
import { MISSING } from "@/lib/insurance/claims";
import { loadBatches, loadClaims, loadUnclaimed } from "@/lib/insurance/claims-server";
import { moneyLabel } from "@/lib/insurance/input";
import { loadClientNames } from "@/lib/insurance/names";
import { loadPractitionerNames, ownerInsurance } from "@/lib/insurance/page";
import { filterQuery, monthEndFilter } from "@/lib/insurance/range";
import { loadPayers, loadSettings } from "@/lib/insurance/server";
import { SUBMIT_BY, type SubmitBy } from "@/lib/insurance/words";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export const dynamic = "force-dynamic";
export const metadata = { title: "Month end" };

export default async function MonthEndPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { studio, today } = await ownerInsurance(await requirePractitionerWithStudio());
  const f = monthEndFilter(await searchParams, today);
  const [claims, payers, team, settings, batches] = await Promise.all([loadClaims(studio.id, f), loadPayers(studio.id), loadPractitionerNames(studio.id), loadSettings(studio.id), loadBatches(studio.id)]);
  const unclaimed = await loadUnclaimed(studio.id, f);
  const incomplete = claims.filter((c) => c.status === "draft"), ready = claims.filter((c) => c.status === "ready" && !c.batch_id), gone = claims.filter((c) => c.submitted_on);
  const names = await loadClientNames(studio.id, [...incomplete, ...ready].map((c) => c.client_id));
  const payerName = new Map(payers.map((p) => [p.id, p.name]));
  const csv = (q: string) => `/insurance/month-end/worksheet.csv?${q}&${PAGE_STUDIO_PARAM}=${studio.id}`;
  const link = "inline-flex min-h-[44px] items-center underline underline-offset-2";
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Month end" />
      <InsuranceNav now="/month-end" />
      <PendingGetForm action="/insurance/month-end" className="flex flex-wrap items-end gap-3" aria-label="Which claims">
        <FieldLabel label="From"><input type="date" name="from" required defaultValue={f.from} max={today} className={fieldControlClass({ fullWidth: false })} /></FieldLabel>
        <FieldLabel label="To"><input type="date" name="to" required defaultValue={f.to} className={fieldControlClass({ fullWidth: false })} /></FieldLabel>
        <FieldLabel label="Insurer"><select name="payer" defaultValue={f.payer ?? ""} className={fieldControlClass({ fullWidth: false })}><option value="">All</option>{payers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></FieldLabel>
        <FieldLabel label="Practitioner"><select name="practitioner" defaultValue={f.practitioner ?? ""} className={fieldControlClass({ fullWidth: false })}><option value="">Everyone</option>{[...team].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></FieldLabel>
        <PendingSubmit className={buttonClasses({ variant: "secondary" })}>Show</PendingSubmit>
      </PendingGetForm>

      {(unclaimed.length > 0 || incomplete.length > 0) && (
        <Section title="Finish these first" testId="month-end-incomplete">
          {unclaimed.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3"><span>{unclaimed.length === 1 ? "1 finished visit has no claim." : `${unclaimed.length} finished visits have no claim.`}</span><PrepareAll from={f.from} to={f.to} payer={f.payer} practitioner={f.practitioner} count={unclaimed.length} /></div>}
          {incomplete.length > 0 && <ul className="divide-y divide-line">{incomplete.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-4 py-2">
              <span className="min-w-0 flex-1 basis-56"><span className="block font-medium break-words text-fg">{names.get(c.client_id) ?? "Client"}</span><span className="text-fg-muted">{[formatLocalDateLabel(c.service_on), c.snapshot.payer.name].join(", ")}</span></span>
              <span className="min-w-0 flex-1 basis-56 text-fg-muted">{c.missing.length === 0 ? "Check it and mark it ready." : c.missing.map((k) => MISSING[k]?.text ?? k).join(", ")}</span>
              <Link href={`/insurance/claims/${c.id}`} className={link}>Open</Link>
            </li>))}</ul>}
        </Section>
      )}

      <Section title={ready.length === 0 ? "Nothing is ready to send" : "Ready to send"} testId="month-end-ready">
        {ready.length > 0 ? <ReadyClaims key={filterQuery(f)} rows={ready.map((c) => ({ id: c.id, client: names.get(c.client_id) ?? "Client", detail: [formatLocalDateLabel(c.service_on), c.snapshot.payer.name].join(", "), amount: moneyLabel(c.charge_minor, c.money_currency) }))} from={f.from} to={f.to} payer={f.payer ?? ""} />
          : <p className="text-fg-muted">Claims you mark ready show here.</p>}
      </Section>

      {batches.length > 0 && (
        <Section title="Lists" testId="month-end-lists">
          <p className="text-fg-muted">Download the worksheet, enter it with your claim service, then record it as sent. Hone doesn&apos;t send claims itself.</p>
          <ul className="divide-y divide-line">
            {batches.map((b) => (
              <li key={b.id} className="flex flex-col gap-2 py-3">
                <span className="flex flex-wrap items-center justify-between gap-x-4"><span>{[`${formatLocalDateLabel(b.from_day)} to ${formatLocalDateLabel(b.to_day)}`, b.payer_id ? payerName.get(b.payer_id) : null].filter(Boolean).join(", ")}<span className="block text-fg-muted">{b.submitted_on ? [`Sent ${formatLocalDateLabel(b.submitted_on)}`, b.submitted_by ? SUBMIT_BY[b.submitted_by as SubmitBy].toLowerCase() : null, b.reference].filter(Boolean).join(", ") : "Not sent yet"}</span></span>
                  <a href={csv(`list=${b.id}`)} className={link}>Download worksheet</a></span>
                {!b.submitted_on && <More label="Record as sent"><SentForm list={b.id} today={today} submitBy={settings?.submit_by ?? "office_ally"} /></More>}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {(ready.length > 0 || gone.length > 0) && <p className="text-sm text-fg-muted">{gone.length > 0 ? `${gone.length} ${gone.length === 1 ? "claim" : "claims"} in these dates already sent. ` : ""}<a href={csv(filterQuery(f))} className={link}>Download everything ready or sent</a></p>}
    </div>
  );
}
