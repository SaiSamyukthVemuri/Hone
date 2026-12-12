import { ClinicalUnavailableNotice } from "@/components/clinical-unavailable-notice";
import { ProfilePanel } from "@/components/profile-panel";
import type { BeforeToday } from "@/lib/sessions/before-today";

export function NeedsAttention({ briefing }: { briefing: Pick<BeforeToday, "unavailable" | "reminders"> }) {
  return (
    <ProfilePanel side testId="profile-needs-attention" title="Needs attention" description="Record reminders">
      {briefing.unavailable && <ClinicalUnavailableNotice testId="needs-attention-unavailable" />}
      {briefing.reminders.length > 0 ? (
        <ul className="flex flex-col divide-y divide-line">
          {briefing.reminders.map((r) => (
            <li key={r} className="flex items-start gap-2 py-2.5 text-[13px] text-fg first:pt-0 last:pb-0">
              <AlertIcon />
              <span className="min-w-0 break-words">{r}</span>
            </li>
          ))}
        </ul>
      ) : (
        !briefing.unavailable && <p className="text-sm text-fg-muted">Nothing needs attention.</p>
      )}
    </ProfilePanel>
  );
}

function AlertIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="mt-0.5 size-3.5 shrink-0 text-amber-600" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </svg>
  );
}
