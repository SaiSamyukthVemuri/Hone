import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { OwnerOnlyNotice, SettingsViewHeading } from "@/components/settings/view-heading";
import { formatLocalDateLabel, localDateString, todayInTz } from "@/lib/booking/tz";
import { addDays } from "@/lib/commissions/periods";
import { FROM_THE_START, replacedBy } from "@/lib/commissions/rules";
import { loadServices, loadSource, loadTeam } from "@/lib/commissions/server";
import { COMMISSION_SETTINGS_PATH, describeRules } from "@/lib/commissions/words";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { AgreementEditor } from "../AgreementEditor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Commission rate" };

export default async function AgreementPage({ params }: { params: Promise<{ who: string }> }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return <OwnerOnlyNotice>Only the studio owner can manage commissions.</OwnerOnlyNotice>;
  const { who } = await params;
  const [source, team, services] = await Promise.all([loadSource(studio.id), loadTeam(studio.id), loadServices(studio.id)]);
  if (!source) redirect(COMMISSION_SETTINGS_PATH);
  const person = who === "studio" ? null : team.find((p) => p.id === who);
  if (person === undefined) notFound();

  const today = todayInTz(studio.timezone);
  const id = person?.id ?? null;
  const name = person?.name ?? "everyone without their own rate";
  const history = source.agreements.filter((a) => a.practitioner_id === id).sort((a, b) => b.version - a.version);
  const current = history.find((a) => a.effective_from <= today && (a.effective_to === null || a.effective_to >= today) && !replacedBy(history, a)) ?? history[0] ?? null;
  const locked = source.statements.filter((s) => id === null || s.practitioner_id === id).map((s) => s.period_end).sort().at(-1) ?? null;
  const minFrom = locked ? addDays(locked, 1) : null;
  const monthStart = `${today.slice(0, 7)}-01`;
  const untouched = history.every((a) => a.effective_from === FROM_THE_START);
  const defaultFrom = untouched ? (minFrom && minFrom > source.settings.tracks_from ? minFrom : source.settings.tracks_from) : minFrom && minFrom > monthStart ? minFrom : monthStart;
  const serviceNames = new Map(services.map((s) => [s.id, s.name]));
  const currency = source.currency ?? "cad";
  const people = Object.fromEntries(team.map((p) => [p.id, p.name]));

  return (
    <section className="flex flex-col gap-8">
      <div>
        <Link href={COMMISSION_SETTINGS_PATH} className="inline-flex min-h-[44px] items-center text-sm font-medium text-fg underline">Back to commissions</Link>
        <SettingsViewHeading title={person ? `Commission rate for ${person.name}` : "Rate for everyone without their own"}>
          {history.length ? "Saving adds a new version. Earlier versions stay on record." : "Set what this person earns from each payment."}
        </SettingsViewHeading>
      </div>
      <AgreementEditor
        key={history[0]?.id ?? "new"}
        who={id} personName={name} version={history[0]?.version ?? 0} initialRules={current?.rules ?? null} defaultFrom={defaultFrom} minFrom={minFrom}
        services={services.map(({ id: s, name: n, active }) => ({ id: s, name: n, active }))} currency={currency} names={people}
      />
      {history.length > 0 && (
        <section aria-labelledby="history-heading" className="flex flex-col gap-3">
          <h3 id="history-heading" className="text-base font-medium text-fg">History</h3>
          <ol className="divide-y divide-line rounded-lg border border-line bg-surface" data-testid="agreement-history">
            {history.map((a) => (
              <li key={a.id} className="p-4 text-sm">
                <p className="font-medium text-fg">
                  {a.effective_from === FROM_THE_START ? "From the start" : `From ${formatLocalDateLabel(a.effective_from)}`}{a.effective_to ? ` to ${formatLocalDateLabel(a.effective_to)}` : ""}
                </p>
                {describeRules(a.rules, serviceNames, currency).map((l) => <p key={l} className="break-words text-fg-muted">{l}</p>)}
                <p className="mt-1 text-xs text-fg-muted">
                  Version {a.version}{a.created_at ? `, saved ${formatLocalDateLabel(localDateString(new Date(a.created_at), studio.timezone))}` : ""}{a.created_by && people[a.created_by] ? ` by ${people[a.created_by]}` : ""}{replacedBy(history, a) ? `. Replaced by version ${replacedBy(history, a)!.version}` : ""}
                </p>
              </li>
            ))}
          </ol>
        </section>
      )}
    </section>
  );
}
