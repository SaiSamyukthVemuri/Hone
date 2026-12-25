import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { OwnerOnlyNotice, SettingsViewHeading } from "@/components/settings/view-heading";
import { formatLocalDateLabel, localDateString } from "@/lib/booking/tz";
import { FROM_THE_START, replacedBy } from "@/lib/commissions/rules";
import { commissionAccess, loadServices, loadSource, loadTeam } from "@/lib/commissions/server";
import { COMMISSION_SETTINGS_PATH, COMMISSIONS_PATH, describeRules } from "@/lib/commissions/words";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { More } from "@/app/(app)/financials/commissions/parts";
import { AgreementEditor } from "../AgreementEditor";
import { editorProps, historyOf } from "../editor-props";

export const dynamic = "force-dynamic";
export const metadata = { title: "Commission rate" };

export default async function AgreementPage({ params }: { params: Promise<{ who: string }> }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return <OwnerOnlyNotice>Only the studio owner can manage commissions.</OwnerOnlyNotice>;
  const { who } = await params;
  if (!(await commissionAccess(studio.id)).available) redirect(COMMISSION_SETTINGS_PATH);
  const [source, team, services] = await Promise.all([loadSource(studio.id), loadTeam(studio.id), loadServices(studio.id)]);
  if (!source) {
    const { data: row, error } = await (await createClient()).from("commission_settings").select("revision").eq("studio_id", studio.id).maybeSingle();
    if (error) throw new Error("Failed to load the commission settings");
    if (row) redirect(COMMISSION_SETTINGS_PATH);
  }
  const person = who === "studio" ? null : team.find((p) => p.id === who);
  if (person === undefined) notFound();

  const id = person?.id ?? null;
  const history = historyOf(source, id);
  const props = editorProps({ id, source, team, services, timezone: studio.timezone });
  const serviceNames = new Map(services.map((s) => [s.id, s.name]));

  return (
    <section className="flex flex-col gap-8">
      <div>
        <Link href={source ? COMMISSIONS_PATH : COMMISSION_SETTINGS_PATH} className="inline-flex min-h-[44px] items-center text-sm font-medium text-fg underline">Back to commissions</Link>
        <SettingsViewHeading title={history.length ? "Change commission" : "Set commission"} />
      </div>
      <AgreementEditor key={history[0]?.id ?? who} {...props} />
      {history.length > 0 && (
        <More label="Earlier rates">
          <ol className="divide-y divide-line rounded-lg border border-line bg-surface" data-testid="agreement-history">
            {history.map((a) => (
              <li key={a.id} className="p-4 text-sm">
                <p className="font-medium text-fg">
                  {a.effective_from === FROM_THE_START ? "From the start" : `From ${formatLocalDateLabel(a.effective_from)}`}{a.effective_to ? ` to ${formatLocalDateLabel(a.effective_to)}` : ""}
                </p>
                {describeRules(a.rules, serviceNames, props.currency).map((l) => <p key={l} className="break-words text-fg-muted">{l}</p>)}
                <p className="mt-1 text-xs text-fg-muted">
                  Version {a.version}{a.created_at ? `, saved ${formatLocalDateLabel(localDateString(new Date(a.created_at), studio.timezone))}` : ""}{a.created_by && props.names[a.created_by] ? ` by ${props.names[a.created_by]}` : ""}{replacedBy(history, a) ? `. Replaced by version ${replacedBy(history, a)!.version}` : ""}
                </p>
              </li>
            ))}
          </ol>
        </More>
      )}
    </section>
  );
}
