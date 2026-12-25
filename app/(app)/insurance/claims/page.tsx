import Link from "next/link";

import { PrepareAll, PrepareClaim } from "@/components/insurance/claim-forms";
import { InsuranceNav } from "@/components/insurance/nav";
import { BOX, Section } from "@/components/insurance/parts";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { StatusPill } from "@/components/ui/status-pill";
import { formatLocalDateLabel } from "@/lib/booking/tz";
import { claimGroup, claimLabel, claimName, closedToSelfPay } from "@/lib/insurance/claims";
import { loadClaims, loadUnclaimed, type ClaimWithMoney } from "@/lib/insurance/claims-server";
import { clientParts } from "@/lib/insurance/client-part";
import { moneyLabel } from "@/lib/insurance/input";
import { loadClientNames } from "@/lib/insurance/names";
import { ownerInsurance } from "@/lib/insurance/page";
import { addDays } from "@/lib/insurance/status";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const metadata = { title: "Claims" };

const SHOW = { you: "Needs you", waiting: "Waiting for the insurer", done: "Finished", all: "All" } as const;
type Show = keyof typeof SHOW;
const PREPARE_DAYS = 90;
const KEEP_DAYS = 730;

function next(c: ClaimWithMoney, selfPay: boolean): string {
  if (c.split.credit > 0) return "The insurer paid more than this visit owed.";
  if (c.status === "draft") return c.missing.length > 0 ? `${c.missing.length} ${c.missing.length === 1 ? "thing is" : "things are"} missing.` : "Check it, then mark it ready.";
  if (c.status === "ready") return "Send it, then record it as sent.";
  if (c.status === "rejected" || c.status === "denied") return c.reason ?? "Correct it or close it.";
  if (c.split.unassigned > 0 && !selfPay) return `${moneyLabel(c.split.unassigned, c.money_currency)} isn't assigned to anyone.`;
  if (c.split.clientOwes > 0) return `The client owes ${moneyLabel(c.split.clientOwes, c.money_currency)}.`;
  return c.submitted_on ? `Sent ${formatLocalDateLabel(c.submitted_on)}.` : "";
}

export default async function ClaimsPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const { studio, today } = await ownerInsurance(await requirePractitionerWithStudio());
  const asked = (await searchParams).show ?? "";
  const show: Show = asked in SHOW ? (asked as Show) : "you";
  const claims = await loadClaims(studio.id, { from: addDays(today, -KEEP_DAYS), to: today });
  const parts = await clientParts(await createClient(), studio.id, claims.filter((c) => c.status === "closed" && c.split.unassigned > 0).map((c) => c.appointment_id));
  const groupOf = (c: ClaimWithMoney) => claimGroup(c, closedToSelfPay(c, parts));
  const from = addDays(today, -PREPARE_DAYS);
  const unclaimed = await loadUnclaimed(studio.id, { from, to: today });
  const shown = show === "all" ? claims : claims.filter((c) => groupOf(c) === show);
  const names = await loadClientNames(studio.id, [...shown.map((c) => c.client_id), ...unclaimed.map((v) => v.client_id)]);
  const count = (s: Show) => (s === "all" ? claims.length : claims.filter((c) => groupOf(c) === s).length);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Claims" />
      <InsuranceNav now="/claims" />
      {unclaimed.length > 0 && (
        <Section title={unclaimed.length === 1 ? "1 finished visit has no claim" : `${unclaimed.length} finished visits have no claim`} testId="unclaimed" aside={<PrepareAll from={from} to={today} count={unclaimed.length} />}>
          <ul className="divide-y divide-line">
            {unclaimed.slice(0, 10).map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                <span className="min-w-0 flex-1 basis-56"><span className="block font-medium break-words text-fg">{names.get(v.client_id) ?? "Client"}</span><span className="text-fg-muted">{[formatLocalDateLabel(v.on), v.case?.payer].filter(Boolean).join(", ")}</span></span>
                <PrepareClaim visit={v.id} day={v.on} caseId={v.case!.id} />
              </li>
            ))}
          </ul>
          {unclaimed.length > 10 && <p className="text-fg-muted">And {unclaimed.length - 10} more.</p>}
        </Section>
      )}
      <nav aria-label="Which claims" className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {(Object.keys(SHOW) as Show[]).map((s) => <Link key={s} href={s === "you" ? "/insurance/claims" : `/insurance/claims?show=${s}`} aria-current={s === show ? "page" : undefined} className={`inline-flex min-h-[44px] items-center ${s === show ? "font-medium text-fg underline underline-offset-4" : "text-fg-muted"}`}>{`${SHOW[s]} (${count(s)})`}</Link>)}
      </nav>
      {shown.length === 0 ? <EmptyState title={show === "you" ? "Nothing needs you" : "No claims here"} description="A claim starts from a finished visit." /> : (
        <ul className={`${BOX} divide-y divide-line text-sm`} data-testid="claims">
          {shown.map((c) => {
            const label = claimLabel(c, c.split);
            return (
              <li key={c.id}>
                <Link href={`/insurance/claims/${c.id}`} className="flex min-h-[44px] flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-surface-sunken">
                  <span className="min-w-0 flex-1 basis-56"><span className="block font-medium break-words text-fg">{names.get(c.client_id) ?? "Client"}</span><span className="text-fg-muted">{[formatLocalDateLabel(c.service_on), c.snapshot.payer.name, claimName(c)].join(", ")}</span></span>
                  <span className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-2"><StatusPill tone={label.tone}>{label.word}</StatusPill><span className="text-fg-muted">{next(c, closedToSelfPay(c, parts))}</span></span>
                  <span className="tabular-nums">{moneyLabel(c.charge_minor, c.money_currency)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
