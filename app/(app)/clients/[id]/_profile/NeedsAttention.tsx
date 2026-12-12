import { ClinicalUnavailableNotice } from "@/components/clinical-unavailable-notice";
import { SectionLabel } from "@/components/ui/section-label";
import type { BeforeToday } from "@/lib/sessions/before-today";

export function NeedsAttention({ briefing }: { briefing: Pick<BeforeToday, "unavailable" | "reminders"> }) {
  return (
    <section data-testid="profile-needs-attention" className="flex flex-col gap-3 rounded-lg border border-line p-5">
      <div>
        <SectionLabel as="h2">Needs attention</SectionLabel>
        <p className="mt-0.5 text-xs text-fg-muted">Record reminders</p>
      </div>
      {briefing.unavailable && <ClinicalUnavailableNotice testId="needs-attention-unavailable" />}
      {briefing.reminders.length > 0 ? (
        <ul className="flex flex-col divide-y divide-line">
          {briefing.reminders.map((r) => (
            <li key={r} className="flex items-start gap-2 py-2 text-sm text-fg first:pt-0 last:pb-0">
              <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-amber-500" />
              <span className="min-w-0 break-words">{r}</span>
            </li>
          ))}
        </ul>
      ) : (
        !briefing.unavailable && <p className="text-sm text-fg-muted">Nothing needs attention.</p>
      )}
    </section>
  );
}
