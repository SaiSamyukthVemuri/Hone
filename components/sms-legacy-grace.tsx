import Link from "next/link";
import { formatGraceLastDay, graceNoticeText, notSendingNoticeText, type GraceRenewal, type LegacyGraceRoster } from "@/lib/sms/legacy-grace-roster";

// Sam, 6 Dec: the practitioner can SEE the legacy-consent grace. Studio-level notice plus the clients on it (Clients page), and a
// badge on each such client's chart. Renders nothing when there is no current grace. Never shows a phone number.

const RENEWAL_LABEL: Record<GraceRenewal, string> = { not_renewed: "Not renewed yet" };

export function LegacyGraceNotice({
  roster,
  timeZone,
  requestConsentHref,
}: {
  roster: LegacyGraceRoster | null;
  timeZone: string;
  /** The sms-copy lane's "Request text consent" path. Without it, no action is offered. */
  requestConsentHref?: (clientId: string) => string;
}) {
  if (!roster) return null;
  // Nobody's texts continue under the grace (a STOP, an archived client, a withdrawn or missing consent): say nothing rather than
  // "Texts to 0 clients continue" (Sam, 6 Dec 2026: a blocked send never produces continuation wording).
  if (!roster.notSending && !roster.listFailed && roster.onGrace.length === 0 && roster.uncheckedCount === 0) return null;
  if (roster.notSending) {
    return (
      <section
        data-legacy-grace-notice
        className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
      >
        <p className="font-medium">{notSendingNoticeText(roster.notSending)}</p>
      </section>
    );
  }
  return (
    <section
      data-legacy-grace-notice
      className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <p className="font-medium">
        {roster.listFailed
          ? `Some clients' texts continue under their earlier consent through ${formatGraceLastDay(roster.until, timeZone)}. The list could not be loaded right now.`
          : graceNoticeText(roster.onGrace.length, roster.until, timeZone)}
      </p>
      <p className="mt-1">After that date these clients get email only until they agree to texts again.</p>
      {roster.onGrace.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1.5">
          {roster.onGrace.map((c) => (
            <li key={c.clientId} data-grace-client={c.clientId} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Link href={`/clients/${c.clientId}`} className="font-medium underline-offset-2 hover:underline">
                {c.displayName}
              </Link>
              <span className="text-amber-800 dark:text-amber-200">{RENEWAL_LABEL[c.renewal]}</span>
              {requestConsentHref && (
                <Link href={requestConsentHref(c.clientId)} className="underline underline-offset-2">
                  Request text consent
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      {roster.uncheckedCount > 0 && (
        <p className="mt-2">
          {roster.uncheckedCount} {roster.uncheckedCount === 1 ? "client" : "clients"} could not be checked right now.
        </p>
      )}
    </section>
  );
}

export function LegacyGraceBadge({ until, timeZone }: { until: Date | null; timeZone: string }) {
  if (!until) return null;
  return (
    <span
      data-legacy-grace-badge
      className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-900/50 dark:text-amber-100"
    >
      Texts: earlier consent through {formatGraceLastDay(until, timeZone)}
    </span>
  );
}
