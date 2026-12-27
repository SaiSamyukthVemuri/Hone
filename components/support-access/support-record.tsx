import type { ReactNode } from "react";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { StatusPill } from "@/components/ui/status-pill";
import { SUPPORT_LENGTHS, SUPPORT_PARTS, SUPPORT_STATES, partList, type SupportSession } from "@/lib/support-access/support";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-3">
      <dt className="w-24 shrink-0 text-fg-muted">{label}</dt>
      <dd className="min-w-0 flex-1 basis-48 break-words">{children}</dd>
    </div>
  );
}

export function SupportRecord({ session: s, timeZone, children }: { session: SupportSession; timeZone: string; children?: ReactNode }) {
  const { label, tone } = SUPPORT_STATES[s.state];
  const at = (iso: string) => <FormattedDateTime iso={iso} timeZone={timeZone} />;
  return (
    <li className="flex flex-col gap-3 px-4 py-4 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 break-words font-medium">{s.operator}</span>
        <StatusPill tone={tone}>{label}</StatusPill>
      </div>
      <dl className="flex flex-col gap-1.5">
        <Fact label="Why">{s.reason}</Fact>
        <Fact label="Parts">{partList(s.parts)}</Fact>
        <Fact label="Asked">{at(s.askedAt)}</Fact>
        {s.state === "waiting" ? <Fact label="Answer by">{at(s.answerBy)}</Fact> : null}
        {s.state === "refused" && s.answeredAt ? <Fact label="Refused">{at(s.answeredAt)}, by {s.answeredBy}</Fact> : null}
        {s.endsAt && s.answeredAt ? <Fact label="Allowed">{at(s.answeredAt)}, by {s.answeredBy}, for {SUPPORT_LENGTHS[s.minutes]}</Fact> : <Fact label="Length">{SUPPORT_LENGTHS[s.minutes]}{s.state === "waiting" ? ", from the moment it is allowed" : ""}</Fact>}
        {s.stoppedAt ? <Fact label={s.state === "withdrawn" ? "Taken back" : "Stopped"}>{at(s.stoppedAt)}, by {s.stoppedBy} for {s.stoppedSide === "studio" ? "the studio" : "Hone"}</Fact>
          : s.endsAt ? <Fact label={s.state === "open" ? "Ends" : "Ended"}>{at(s.endsAt)}</Fact> : null}
      </dl>
      {s.answeredAt && s.endsAt ? <Views session={s} at={at} /> : null}
      {children}
    </li>
  );
}

function Views({ session, at }: { session: SupportSession; at: (iso: string) => ReactNode }) {
  if (session.views.length === 0) return <p className="text-fg-muted">Nothing was opened.</p>;
  return (
    <details>
      <summary className="w-fit cursor-pointer py-2 font-medium">Opened {session.views.length === 1 ? "once" : `${session.views.length} times`}</summary>
      <ul className="mt-1 flex flex-col gap-1">
        {session.views.map((view, i) => <li key={i} className="flex flex-wrap gap-x-3"><span className="w-44">{SUPPORT_PARTS[view.part].label}</span><span className="text-fg-muted">{at(view.at)}</span></li>)}
      </ul>
    </details>
  );
}
