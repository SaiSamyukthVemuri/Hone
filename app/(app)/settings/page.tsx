import Link from "next/link";
import { TextsToTurnOn } from "@/app/(app)/settings/integrations/text-messaging/TextsToTurnOn";
import { PendingLink } from "@/components/pending-link";
import { SettingIcon } from "@/components/settings/setting-icon";
import { Card } from "@/components/ui/card";
import { CONTROL_MIN_TOUCH, COVER_LINK, cx } from "@/components/ui/control-base";
import { StatusPill } from "@/components/ui/status-pill";
import { studioManagesAppointments } from "@/lib/booking/client-self-service-policy";
import { getNewClientAdmissionMode } from "@/lib/booking/new-client-admission";
import { isOpenDay } from "@/lib/booking/new-client-readiness";
import { getStudioWideDefaultsSafe } from "@/lib/booking/studio-wide-availability";
import { formatClockLabel, resolveTimeFormat } from "@/lib/booking/tz";
import { getSettingsNavigation } from "@/lib/settings/nav-registry";
import { buildSettingsOverview } from "@/lib/settings/overview";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const descriptions: Record<string, string> = {
  "Getting started": "Finish the steps that get your studio ready to book.",
  "Booking & availability": "Set studio hours and choose what clients can book.",
  "Messages": "Manage the messages your studio sends.",
  "Payments & fees": "Set up payments, saved cards and cancellation fees.",
  "Client forms & care": "Manage intake, consent and postcare.",
  "Studio & team": "Manage studio details and how your team works.",
  "Services & machines": "Manage your booking menu and treatment equipment.",
  "Connections & data": "Manage connected tools and studio data.",
  "My profile": "Update your personal details and calendar preferences.",
};
const admissionLabels = {
  closed: "Returning clients only",
  waitlist: "Taking waitlist requests",
  open: "Accepting new bookings",
};
const admissionTone = { closed: "neutral", waitlist: "info", open: "success" } as const;
const admissionShort = { closed: "Closed", waitlist: "Waitlist", open: "Open" };
const summaryPanel = "flex min-w-0 flex-col rounded-xl border border-line bg-surface p-4";
const summaryLabel = "text-xs text-fg-muted";
const summaryValue = "mt-1 text-xl font-semibold tracking-tight text-fg";

async function BookingSummary({ studio }: { studio: Studio }) {
  const [admission, defaults] = await Promise.all([
    getNewClientAdmissionMode(studio),
    createClient().then((client) => getStudioWideDefaultsSafe(client, studio.id)).catch(() => null),
  ]);
  const managed = studioManagesAppointments(studio);
  const format = resolveTimeFormat(studio);
  const openDays = dayNames.flatMap((day, index) => {
    const row = defaults?.find((record) => record.day_of_week === index);
    if (!row || !isOpenDay(row)) return [];
    return [{ day, hours: `${formatClockLabel(row.open_time!.slice(0, 5), format)} – ${formatClockLabel(row.close_time!.slice(0, 5), format)}` }];
  });
  const accessibleDays = new Set(openDays.map(({ day }) => day));
  const hoursLabel = !defaults ? "Weekly hours unavailable"
    : !openDays.length ? "Closed all week"
    : openDays.length === 7 ? "Open every day"
    : openDays.map(({ day }) => day.slice(0, 3)).join(", ");
  const sameHours = openDays.length > 0 && openDays.every(({ hours }) => hours === openDays[0].hours);
  const editLink = "mt-auto inline-flex min-h-11 items-center self-start text-sm font-medium text-fg underline decoration-line-strong underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2";

  return (
    <section aria-label="Current booking settings" className="grid gap-3 sm:grid-cols-2">
      <div className={summaryPanel}>
        <div className="flex items-baseline justify-between gap-2">
          <h2 className={summaryLabel}>New clients</h2>
          {managed ? <StatusPill tone="info">Studio-managed</StatusPill>
            : admission.ok && <StatusPill tone={admissionTone[admission.mode]}>{admissionShort[admission.mode]}</StatusPill>}
        </div>
        {managed ? <>
          <p className={summaryValue}>Online booking is off</p>
          <p className="mt-1 text-sm text-fg-muted">Your studio books and changes every appointment.</p>
          <PendingLink href="/settings/studio/client-self-service" className={editLink}>Edit studio-managed appointments</PendingLink>
        </> : <>
          <p className={summaryValue}>
            {admission.ok ? admissionLabels[admission.mode] : "Admission status unavailable"}
          </p>
          <PendingLink href="/settings/booking/link#admission-options" className={editLink}>Edit new-client admission</PendingLink>
        </>}
      </div>
      <div className={summaryPanel}>
        <h2 className={summaryLabel}>Studio weekly hours</h2>
        {defaults && <ul aria-label="Open days" className="my-2 flex justify-between gap-1">
          {dayNames.map(day => <li key={day} title={day + (accessibleDays.has(day) ? " · Open" : " · Closed")} className="flex flex-col items-center gap-1 text-xs">
            <span aria-hidden>{day.slice(0, 3)}</span><span className="sr-only">{day} {accessibleDays.has(day) ? "open" : "closed"}</span>
            <span aria-hidden className={"size-1.5 rounded-full " + (accessibleDays.has(day) ? "bg-data-positive" : "bg-neutral-300")}/>
          </li>)}
        </ul>}
        {(sameHours || !openDays.length) && <p className={cx(summaryValue, "tabular-nums")}>
          {hoursLabel}{sameHours && <span className="font-normal"> · {openDays[0].hours}</span>}
        </p>}
        {!sameHours && openDays.length > 0 && (
          <ul aria-label="Hours by day" className="mt-1 flex flex-wrap gap-x-3 text-sm font-medium tabular-nums text-fg">
            {openDays.map(({ day, hours }) => <li key={day}>{day.slice(0, 3)} · {hours}</li>)}
          </ul>
        )}
        <PendingLink href="/settings/availability#weekly-hours" className={editLink}>Edit weekly hours</PendingLink>
      </div>
    </section>
  );
}

export default async function SettingsIndexPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const role = practitioner.role === "owner" ? "owner" : "practitioner";
  const { items } = await getSettingsNavigation(role, studio);
  const sections = buildSettingsOverview(items, {
    isOwner: role === "owner",
    googleCalendarEnabled: studio.google_calendar_connection_enabled === true,
  });

  return (
    <div className="space-y-6">
      <header>
        <h1 data-settings-heading tabIndex={-1} className="text-3xl font-semibold tracking-tight text-fg outline-none">Studio settings</h1>
        <p className="mt-1 text-sm text-neutral-600">{studio.name}</p>
      </header>
      {role === "owner" && <TextsToTurnOn studioId={studio.id} />}
      {role === "owner" && <BookingSummary studio={studio} />}
      <section aria-labelledby="settings-directory-title">
        <h2 id="settings-directory-title" className="mb-3 text-lg font-semibold tracking-tight">Settings directory</h2>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {sections.map(section => (
            <Card as="section" key={section.name} interactive padded={false} className="min-w-0 p-4">
              <h3 className="flex items-center gap-2.5 text-base font-semibold">
                <span className="grid size-8 shrink-0 place-items-center rounded-md bg-surface-sunken"><SettingIcon name={section.name}/></span>
                <Link href={section.links[0].href} className={cx(CONTROL_MIN_TOUCH, "pointer-fine:min-h-10 justify-start", COVER_LINK)}>{section.name}</Link>
              </h3>
              {descriptions[section.name] && <p className="mt-2 text-sm text-fg-muted">{descriptions[section.name]}</p>}
              <ul className="mt-2 flex flex-wrap gap-x-4">
                {section.links.slice(0, 2).map(link => <li key={link.href}><PendingLink href={link.href} className={cx(CONTROL_MIN_TOUCH, "pointer-fine:min-h-10 z-10 justify-start text-sm text-fg-muted underline-offset-4 hover:text-fg hover:underline")}>{link.label}</PendingLink></li>)}
              </ul>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}