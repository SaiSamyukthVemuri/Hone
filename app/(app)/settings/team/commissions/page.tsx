import Link from "next/link";

import { More } from "@/app/(app)/financials/commissions/parts";
import { OwnerOnlyNotice, SettingsViewHeading } from "@/components/settings/view-heading";
import { buttonClasses } from "@/components/ui/button";
import { todayInTz } from "@/lib/booking/tz";
import { commissionAccess, loadServices, loadSource, loadTeam } from "@/lib/commissions/server";
import { COMMISSIONS_PATH } from "@/lib/commissions/words";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { AgreementEditor } from "./AgreementEditor";
import { editorProps } from "./editor-props";
import { SettingsForm } from "./SettingsForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Commissions" };

const INTRO = "Hone works out commission from the payments you record. It doesn't pay anyone.";

export default async function CommissionSettingsPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return <OwnerOnlyNotice>Only the studio owner can manage commissions.</OwnerOnlyNotice>;
  const access = await commissionAccess(studio.id);
  if (!access.available) {
    return <section><SettingsViewHeading title="Commissions">Commissions aren&apos;t available for this studio yet.</SettingsViewHeading></section>;
  }

  const supabase = await createClient();
  const [{ data: row, error }, source] = await Promise.all([
    supabase.from("commission_settings").select("enabled, tracks_from, period_kind, period_anchor, practitioner_access, revision").eq("studio_id", studio.id).maybeSingle(),
    loadSource(studio.id),
  ]);
  if (error) throw new Error("Failed to load the commission settings");

  if (!row) {
    const [team, services] = await Promise.all([loadTeam(studio.id), loadServices(studio.id)]);
    const someone = team.find((p) => p.active && p.id !== practitioner.id) ?? team.find((p) => p.id === practitioner.id);
    return (
      <section className="flex flex-col gap-8">
        <SettingsViewHeading title="Set commission">{INTRO}</SettingsViewHeading>
        <AgreementEditor {...editorProps({ id: someone?.id ?? null, source: null, team, services, timezone: studio.timezone })} />
      </section>
    );
  }

  const today = todayInTz(studio.timezone);
  const initial = {
    revision: row.revision, enabled: row.enabled, tracksFrom: row.tracks_from ?? `${today.slice(0, 7)}-01`, periodKind: row.period_kind,
    anchor: row.period_anchor, practitionerAccess: row.practitioner_access,
  };
  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Commissions">{INTRO}</SettingsViewHeading>
      {source && <div><Link href={COMMISSIONS_PATH} className={buttonClasses()}>See commissions</Link></div>}
      <SettingsForm key={initial.revision} initial={initial} first={!source} startLocked={(source?.statements.length ?? 0) > 0} />
      <More label="How it's counted">
        <ul className="list-disc space-y-1 pl-5 text-sm text-fg">
          <li>Commission is a share of what clients actually paid, after discounts and refunds.</li>
          <li>Tax, and cancellation and no-show fees, are left out. Stripe and Hone fees aren&apos;t deducted.</li>
          <li>Hone doesn&apos;t record tips. If a tip is part of an amount you record, it counts.</li>
          <li>A card payment taken without a visit on the calendar isn&apos;t counted. Commissions tells you when there are any.</li>
          <li>An e-transfer counts once you confirm it.</li>
          <li>A refund after a statement is final comes off the next statement.</li>
          <li>A dispute with a client&apos;s bank changes nothing by itself. Add an adjustment if you lose one.</li>
        </ul>
      </More>
    </section>
  );
}
