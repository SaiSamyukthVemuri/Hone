import Link from "next/link";
import { ClinicalUnavailableNotice } from "@/components/clinical-unavailable-notice";
import { PROFILE_TEXT_ACTION, ProfilePanel } from "@/components/profile-panel";
import type { BeforeToday } from "@/lib/sessions/before-today";

// A client-record reminder is fixed on the client form; every other reminder is about the last treatment record.
const reminderAction = (reminder: string, editHref: string, reviewHref: string | null) =>
  reminder.startsWith("Client ")
    ? { label: "Edit", href: editHref, sub: null }
    : reviewHref
      ? { label: "Review", href: reviewHref, sub: "Last treatment record" }
      : null;

export function NeedsAttention({
  briefing,
  editHref,
  reviewHref,
}: {
  briefing: Pick<BeforeToday, "unavailable" | "reminders">;
  editHref: string;
  reviewHref: string | null;
}) {
  return (
    <ProfilePanel side testId="profile-needs-attention" title="Needs attention" description="Record reminders">
      {briefing.unavailable && <ClinicalUnavailableNotice testId="needs-attention-unavailable" />}
      {briefing.reminders.length > 0 ? (
        <ul className="flex flex-col divide-y divide-line">
          {briefing.reminders.map((r) => {
            const action = reminderAction(r, editHref, reviewHref);
            return (
              <li key={r} className="flex items-center gap-2 py-1.5 text-[13px] text-fg first:pt-0 last:pb-0">
                <AlertIcon />
                <span className="min-w-0 flex-1 break-words">
                  {r}
                  {action?.sub && <span className="block text-[11px] text-fg-muted">{action.sub}</span>}
                </span>
                {action && (
                  <Link href={action.href} className={PROFILE_TEXT_ACTION} aria-label={`${action.label}: ${r}`}>
                    {action.label}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        !briefing.unavailable && <p className="text-sm text-fg-muted">Nothing needs attention.</p>
      )}
    </ProfilePanel>
  );
}

function AlertIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-3.5 shrink-0 text-amber-600" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </svg>
  );
}
