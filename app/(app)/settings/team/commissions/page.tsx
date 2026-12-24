import Link from "next/link";

import { OwnerOnlyNotice, SettingsViewHeading } from "@/components/settings/view-heading";
import { buttonClasses } from "@/components/ui/button";
import { agreementOn, type Agreement } from "@/lib/commissions/rules";
import { commissionAccess, loadServices, loadSource, loadTeam } from "@/lib/commissions/server";
import { COMMISSION_SETTINGS_PATH, COMMISSIONS_PATH, describeRules } from "@/lib/commissions/words";
import { todayInTz } from "@/lib/booking/tz";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { SettingsForm } from "./SettingsForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Commissions" };

const INTRO = "Hone works out each practitioner's commission from the payments you record. It doesn't pay anyone.";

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
  const today = todayInTz(studio.timezone);
  const initial = {
    revision: row?.revision ?? 0, enabled: row?.enabled ?? false, tracksFrom: row?.tracks_from ?? `${today.slice(0, 7)}-01`, periodKind: row?.period_kind ?? "month",
    anchor: row?.period_anchor ?? "2024-01-01", practitionerAccess: row?.practitioner_access ?? false,
  };

  if (!source) {
    return (
      <section className="flex flex-col gap-8">
        <SettingsViewHeading title="Commissions">{INTRO}</SettingsViewHeading>
        <SettingsForm key={initial.revision} initial={initial} first startLocked={false} />
      </section>
    );
  }

  const [team, services] = await Promise.all([loadTeam(studio.id), loadServices(studio.id)]);
  const names = new Map(services.map((s) => [s.id, s.name]));
  const currency = source.currency ?? "cad";
  const studioRate = agreementOn(source.agreements, "", today);
  const withRates = new Set(source.agreements.map((a) => a.practitioner_id));
  const people = team.filter((p) => p.active || withRates.has(p.id));
  const describe = (a: Agreement | null) => (a ? describeRules(a.rules, names, currency) : []);

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Commissions">{INTRO}</SettingsViewHeading>

      <section aria-labelledby="rates-heading" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h3 id="rates-heading" className="text-base font-medium text-fg">Rates today</h3>
          <Link href={COMMISSIONS_PATH} className="inline-flex min-h-[44px] items-center text-sm font-medium text-fg underline">See commissions</Link>
        </div>
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface" data-testid="commission-rates">
          <RateRow href={`${COMMISSION_SETTINGS_PATH}/studio`} name="Everyone without their own rate" lines={describe(studioRate)} empty="Not set. People without their own rate earn nothing until you add one." />
          {people.map((p) => {
            const own = agreementOn(source.agreements.filter((a) => a.practitioner_id === p.id), p.id, today);
            return <RateRow key={p.id} href={`${COMMISSION_SETTINGS_PATH}/${p.id}`} name={p.active ? p.name : `${p.name} (no longer active)`} lines={describe(own)} empty={studioRate ? "Uses the rate for everyone" : "Not set"} />;
          })}
        </ul>
      </section>

      <section aria-labelledby="how-heading" className="flex flex-col gap-3">
        <h3 id="how-heading" className="text-base font-medium text-fg">How it&apos;s counted</h3>
        <ul className="list-disc space-y-1 pl-5 text-sm text-fg">
          <li>Commission is a share of what clients actually paid, after discounts and refunds.</li>
          <li>Tax, and cancellation and no-show fees, are left out. Stripe and Hone fees aren&apos;t deducted.</li>
          <li>Hone doesn&apos;t record tips. If a tip is part of an amount you record, it counts.</li>
          <li>A card payment taken without a visit on the calendar isn&apos;t counted. Commissions tells you when there are any.</li>
          <li>An e-transfer counts once you confirm it.</li>
          <li>A refund after a statement is final comes off the next statement.</li>
          <li>A dispute with a client&apos;s bank changes nothing by itself. Add an adjustment if you lose one.</li>
        </ul>
      </section>

      <section aria-labelledby="settings-heading" className="flex flex-col gap-3">
        <h3 id="settings-heading" className="text-base font-medium text-fg">Settings</h3>
        <SettingsForm key={initial.revision} initial={initial} first={false} startLocked={source.statements.length > 0} />
      </section>
    </section>
  );
}

function RateRow({ href, name, lines, empty }: { href: string; name: string; lines: string[]; empty: string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4">
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-medium text-fg">{name}</p>
        {lines.length === 0 ? <p className="text-sm text-fg-muted">{empty}</p> : lines.map((l) => <p key={l} className="break-words text-sm text-fg-muted">{l}</p>)}
      </div>
      <Link href={href} aria-label={`${lines.length ? "Change" : "Set"} rate for ${name}`} className={buttonClasses({ size: "sm" })}>{lines.length ? "Change rate" : "Set rate"}</Link>
    </li>
  );
}
