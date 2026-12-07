import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import Link from "next/link";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { redirect } from "next/navigation";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { hasAftercare as studioHasAftercare, hasBothPolicies as studioHasBothPolicies, isLaunchComplete } from "@/lib/settings/launch-completion";
import { CONSENT_SETTINGS_HREF } from "@/lib/consent/launch-readiness";
import {
  getNewClientReadiness,
  NEW_CLIENT_BLOCKER_AUTHORITIES,
  NEW_CLIENT_BLOCKER_PREREQUISITES,
  type NewClientBlockerKey,
} from "@/lib/booking/new-client-readiness";
import {
  StatusPill,
  type StatusTone,
} from "@/components/ui/status-pill";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";

type Status =
  | "ready"
  | "needs_setup"
  | "optional"
  | "not_enabled"
  | "manual"
  // A fact this page could not establish. Distinct from "needs_setup" on
  // purpose: telling an owner to create a consent form they already have
  // is a different lie from telling them they are ready. Excluded from
  // both counters below, because it is neither done nor to do.
  | "unknown"
  // A CONDITIONAL fact whose prerequisites are not met yet, so it was never
  // evaluated. Distinct from "ready" for the same reason "unknown" is: the
  // absence of a blocker that was deliberately not computed is not evidence
  // that the good thing is true. Excluded from both counters -- it is neither
  // done nor to do, it is not yet askable.
  | "not_applicable";

type Row = {
  title: string;
  status: Status;
  detail?: string;
  cta?: { label: string; href: string };
  secondaryCta?: { label: string; href: string; newTab?: boolean };
};

function nonEmpty(s: string | null | undefined): boolean {
  return typeof s === "string" && s.trim().length > 0;
}

export default async function LaunchChecklistPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can view the launch checklist.</OwnerOnlyNotice>;
  }
  const readiness = await getNewClientReadiness(studio);
  if (isLaunchComplete(readiness, studio)) redirect("/settings/profile");
  const provenBlockers = new Set<NewClientBlockerKey>(
    readiness.status === "not_ready" ? readiness.blockers.map((b) => b.key) : [],
  );
  const unavailableAuthorities = new Set(
    readiness.status === "ready" ? [] : readiness.unavailable,
  );

  const owned = (key: NewClientBlockerKey): Row["status"] => {
    const authorities = NEW_CLIENT_BLOCKER_AUTHORITIES[key];
    if (authorities.some((a) => unavailableAuthorities.has(a))) return "unknown";
    if (
      NEW_CLIENT_BLOCKER_PREREQUISITES[key].some((pre) => provenBlockers.has(pre))
    ) {
      return "not_applicable";
    }
    return provenBlockers.has(key) ? "needs_setup" : "ready";
  };

  const chosen = (key: NewClientBlockerKey): Row["status"] => {
    const status = owned(key);
    return status === "needs_setup" ? "manual" : status;
  };

  const hasAftercare = studioHasAftercare(studio);
  const hasBothPolicies = studioHasBothPolicies(studio);
  const hasFeedToken = nonEmpty(practitioner.calendar_feed_token_hash);
  const hasSlug = nonEmpty(studio.slug);
  const bookingUrl = hasSlug
    ? `${getRequiredAppOrigin()}/book/${studio.slug}`
    : null;

  const rows: Row[] = [
    {
      title: "Studio profile",
      status: owned("studio_name"),
      detail: provenBlockers.has("studio_name")
        ? "Set the studio name."
        : "Studio name set.",
      cta: { label: "Open Studio settings", href: "/settings/studio/details" },
    },
    {
      title: "Public booking link",
      status: owned("booking_link"),
      detail: bookingUrl ?? "Set a booking slug to enable the public link.",
      cta: hasSlug && bookingUrl
        ? { label: "Open public booking page", href: bookingUrl }
        : { label: "Open booking settings", href: "/settings/booking/link" },
      secondaryCta: hasSlug
        ? { label: "Open booking settings", href: "/settings/booking/link" }
        : undefined,
    },
    {
      title: "Booking settings",
      status: owned("booking_settings"),
      detail: provenBlockers.has("booking_settings")
        ? "Set a valid time zone, appointment duration, buffer and booking horizon."
        : "Time zone, appointment duration, buffer and booking horizon are set.",
      cta: { label: "Open booking settings", href: "/settings/booking/window" },
    },
    {
      title: "Consultation service",
      status: owned("consultation_service"),
      detail: unavailableAuthorities.has("services")
        ? "Couldn't check your services just now. Open Services to confirm."
        : provenBlockers.has("consultation_service")
          ? "Add an active service a new client can book (e.g. New Client Consultation)."
          : "At least one active consultation service exists.",
      cta: { label: "Open Services", href: "/settings/services" },
    },
    {
      title: "Availability",
      status: owned("availability"),
      detail: unavailableAuthorities.has("availability")
        ? "Couldn't check your availability just now. Open Availability to confirm."
        : provenBlockers.has("availability")
          ? "Open at least one weekday for public booking in availability defaults."
          : "At least one weekday is open to public booking with hours set.",
      cta: { label: "Open Availability", href: "/settings/availability" },
    },
    {
      title: "Bookable consultation window",
      status: owned("bookable_window"),
      detail:
        unavailableAuthorities.has("availability") ||
        unavailableAuthorities.has("services")
          ? "Couldn't check your services and availability just now. Open Availability to confirm."
          : provenBlockers.has("consultation_service") ||
              provenBlockers.has("availability")
            ? "Checked once you have a consultation service and an open day."
            : provenBlockers.has("bookable_window")
              ? "No open window is long enough for one of your consultations. Lengthen a day, or shorten the consultation."
              : "At least one open window fits a consultation a new client can book.",
      cta: { label: "Open Availability", href: "/settings/availability" },
    },
    {
      title: "New client admission",
      status: chosen("wait_admission"),
      detail: unavailableAuthorities.has("admission")
        ? "The new-client admission mode could not be read, so whether new clients are routed to the waitlist is unknown."
        : provenBlockers.has("wait_admission")
          ? "New clients join the waitlist instead of booking directly. Invited clients can still book."
          : "Waitlist admission is off, so new clients are not routed to the waitlist.",
      cta: { label: "Open Waitlist settings", href: WAITLIST_PATH },
    },
    {
      title: "Not accepting new clients",
      status: chosen("admission_closed"),
      detail: unavailableAuthorities.has("admission")
        ? "The new-client admission mode could not be read, so whether new clients are blocked is unknown."
        : provenBlockers.has("admission_closed")
          ? "New clients cannot book or join a waitlist. Existing clients are unaffected."
          : "New clients are not blocked from this studio.",
      cta: { label: "Open booking settings", href: "/settings/booking/link" },
    },
    {
      title: "Client confirmation emails",
      status: studio.send_confirmation_emails ? "ready" : "needs_setup",
      detail: studio.send_confirmation_emails
        ? "Clients receive confirmation emails with the intake link."
        : "Turn on confirmation emails so clients receive the intake link after booking.",
      cta: { label: "Open email settings", href: "/settings/studio/email" },
    },
    {
      title: "Intake form",
      status: "ready",
      detail:
        "Preview available. The current intake form is shown to every new client booked through Hone.",
      cta: {
        label: "Open Forms & postcare",
        href: "/settings/forms/intake-preview",
      },
    },
    {
      title: "Treatment consent form",
      status: owned("treatment_consent"),
      detail: unavailableAuthorities.has("treatment_consent")
        ? "Couldn't check your consent forms just now. Open Consent forms to confirm."
        : provenBlockers.has("treatment_consent")
          ? "Create a treatment consent form and make it live. Until you do, the intake asks new clients for no consent."
          : "A treatment consent form is live in the client portal, so the intake presents it.",
      cta: { label: "Open Consent forms", href: CONSENT_SETTINGS_HREF },
    },
    {
      title: "Postcare email content",
      status: hasAftercare ? "ready" : "needs_setup",
      detail: hasAftercare
        ? "Aftercare text is set."
        : "Write aftercare text before sending postcare emails.",
      cta: {
        label: "Open Postcare editor",
        href: "/settings/forms/postcare",
      },
    },
    {
      title: "Cancellation and no-show policy",
      status: hasBothPolicies ? "ready" : "needs_setup",
      detail: hasBothPolicies
        ? "Both policies are set."
        : "Write a cancellation policy and a no-show policy before card-on-file is offered later.",
      cta: { label: "Open Policies", href: "/settings/forms/cancellation-policy" },
    },
    {
      title: "Calendar feed",
      status: hasFeedToken ? "ready" : "optional",
      detail: hasFeedToken
        ? "Calendar feed URL exists. Subscribe to it in Google Calendar or Apple Calendar."
        : "Optional one-way calendar subscription. Generate a URL in your profile when you want to subscribe.",
      cta: { label: "Open Profile", href: "/settings/profile" },
    },
    {
      title: "Card-on-file",
      status: "manual",
      detail:
        "Clients save a card in the client portal after signing the card authorization; readiness and live/test status are shown on the Payments page. Booking-time card collection is off: clients can still book without entering a card.",
      cta: { label: "Open Payments", href: "/settings/payments" },
    },
    {
      title: "First test booking",
      status: "manual",
      detail:
        "Run one fake booking through your public link before sending your first real client. This step is not detected automatically.",
      cta: bookingUrl
        ? { label: "Open public booking page", href: bookingUrl }
        : undefined,
    },
  ];

  const readyCount = rows.filter((r) => r.status === "ready").length;
  const needsSetupCount = rows.filter((r) => r.status === "needs_setup").length;

  return (
    <section className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h2 tabIndex={-1} data-settings-heading className="text-xl font-medium outline-none">Ready for booking checklist</h2>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Walk this once before sending your first real client through
          Hone. Each item is a single plain-English requirement with a
          direct link. Booking still works regardless of these statuses.
        </p>
        <p className="text-xs text-neutral-500">
          <span className="font-medium text-emerald-700 dark:text-emerald-300">
            {readyCount} ready
          </span>
          {" · "}
          <span className="font-medium text-amber-800 dark:text-amber-200">
            {needsSetupCount} still to do
          </span>
        </p>
      </header>

      <div className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-700 dark:bg-amber-950/30">
        <p className="font-medium text-amber-900 dark:text-amber-100">
          Payment status is shown on the Payments page. Booking-time card
          collection is off; nothing on this checklist charges anyone.
        </p>
        <p className="mt-1 text-amber-900/80 dark:text-amber-100/80">
          Some items below are manual reminders. Use this as an onboarding
          checklist, not an automated review.
        </p>
      </div>

      <ul className="flex flex-col gap-3">
        {rows.map((row) => (
          <ChecklistRow key={row.title} row={row} />
        ))}
      </ul>
    </section>
  );
}

function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

function ChecklistRow({ row }: { row: Row }) {
  return (
    <li className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <StatusBox status={row.status} />
        <div className="flex flex-col gap-1 min-w-0">
          <p className="flex flex-wrap items-baseline gap-2 text-sm font-medium text-neutral-900 dark:text-neutral-100">
            <span>{row.title}</span>
            <ChecklistStatusPill status={row.status} />
          </p>
          {row.detail && (
            <p className="break-words text-xs text-neutral-600 dark:text-neutral-400">
              {row.detail}
            </p>
          )}
        </div>
      </div>
      {(row.cta || row.secondaryCta) && (
        <div className="flex flex-wrap items-center gap-2 self-start">
          {row.cta && (
            <Link
              href={row.cta.href}
              target={isExternalHref(row.cta.href) ? "_blank" : undefined}
              rel={isExternalHref(row.cta.href) ? "noreferrer" : undefined}
              className="whitespace-nowrap rounded-md border border-neutral-900 bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800 dark:border-white dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
            >
              {row.cta.label}
              {isExternalHref(row.cta.href) ? " ↗" : ""}
            </Link>
          )}
          {row.secondaryCta && (
            <Link
              href={row.secondaryCta.href}
              target={
                row.secondaryCta.newTab || isExternalHref(row.secondaryCta.href)
                  ? "_blank"
                  : undefined
              }
              rel={
                row.secondaryCta.newTab || isExternalHref(row.secondaryCta.href)
                  ? "noreferrer"
                  : undefined
              }
              className="whitespace-nowrap rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
            >
              {row.secondaryCta.label}
            </Link>
          )}
        </div>
      )}
    </li>
  );
}

function StatusBox({ status }: { status: Status }) {
  const isDone = status === "ready";
  const isTodo = status === "needs_setup";
  return (
    <span
      aria-hidden
      className={`mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded border-2 text-xs font-bold ${
        isDone
          ? "border-emerald-600 bg-emerald-600 text-white dark:border-emerald-400 dark:bg-emerald-400 dark:text-neutral-900"
          : isTodo
            ? "border-amber-500 bg-amber-50 text-amber-700 dark:border-amber-400 dark:bg-amber-950 dark:text-amber-200"
            : "border-neutral-300 bg-white text-neutral-400 dark:border-neutral-700 dark:bg-neutral-950"
      }`}
    >
      {isDone ? "✓" : ""}
    </span>
  );
}

function ChecklistStatusPill({ status }: { status: Status }) {
  const { label, tone } = ((): { label: string; tone: StatusTone } => {
    switch (status) {
      case "ready":
        return { label: "Done", tone: "success" };
      case "needs_setup":
        return { label: "To do", tone: "warning" };
      case "optional":
        return { label: "Optional", tone: "neutral" };
      case "not_enabled":
        return { label: "Not enabled", tone: "neutral" };
      case "manual":
        return { label: "Manual", tone: "info" };
      case "unknown":
        return { label: "Check", tone: "warning" };
      case "not_applicable":
        return { label: "Not yet", tone: "neutral" };
    }
  })();
  return <StatusPill tone={tone}>{label}</StatusPill>;
}
