import type { ReactNode } from "react";
import Link from "next/link";
import { StatusPill } from "@/components/ui/status-pill";
import { claimLabel, claimName, EVENT_WORDS, type Claim, type ClaimEvent, type ClaimStatus, type VisitSplit } from "@/lib/insurance/claims";
import { Section } from "./parts";
import { More } from "./save-form";

const reviewTitle: Record<ClaimStatus, string> = {
  draft: "Review claim details",
  ready: "Record an external submission",
  submitted: "Record the insurer’s response",
  pending: "Record the insurer’s response",
  rejected: "Review the rejection",
  denied: "Review the denial",
  answered: "Review payment",
  closed: "Claim record",
  corrected: "Previous version",
};

type Summary = Pick<Claim, "id" | "status" | "version" | "missing" | "reason"> & { split: Pick<VisitSplit, "open" | "credit"> };

export function ClaimReview({ claim, events, children }: {
  claim: Summary;
  events: readonly ClaimEvent[];
  children?: ReactNode;
}) {
  const { word, tone } = claimLabel(claim, claim.split);
  const testActivity = events.some((event) => event.claim_id === claim.id && event.source === "simulated");
  const title = claim.status === "draft" && claim.missing.length ? "Complete the claim" : reviewTitle[claim.status];
  return (
    <Section title={title} testId="claim-next" aside={
      <div role="status" className="flex flex-wrap items-center gap-2">
        {testActivity && <StatusPill tone="warning">Includes test activity</StatusPill>}
        {tone === "danger" || tone === "warning"
          ? <StatusPill tone={tone}>{word}</StatusPill>
          : <span className="text-fg-muted">{word}</span>}
      </div>
    }>
      {claim.reason && <p className="break-words">{claim.reason}</p>}
      {claim.status === "ready" && <p>Send the claim outside Hone before recording it here.</p>}
      {claim.split.credit > 0 && (
        <a href="#insurance-payments" className="inline-flex min-h-11 items-center underline underline-offset-2">Review the extra insurer payment</a>
      )}
      {children}
    </Section>
  );
}

type Version = Pick<Claim, "id" | "number" | "version">;

export function ClaimHistory({ events, versions, current, team, when }: {
  events: readonly ClaimEvent[];
  versions: readonly Version[];
  current: Pick<Claim, "id" | "status">;
  team: ReadonlyMap<string, string>;
  when: (iso: string) => string;
}) {
  const latest = versions.at(-1);
  const links = versions.filter((v) => v.id !== current.id && !(current.status === "corrected" && v.id === latest?.id));
  if (!events.length && !links.length) return null;
  const versionById = new Map(versions.map((v) => [v.id, v.version]));
  const entries = (items: readonly ClaimEvent[]) => (
    <ol className="flex flex-col gap-3" aria-label="Claim activity, newest first">
      {items.map((event) => {
        const version = versionById.get(event.claim_id);
        return (
          <li key={event.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <div className="min-w-0 break-words">
              <div className="flex flex-wrap items-center gap-2">
                <span>{Object.hasOwn(EVENT_WORDS, event.action) ? EVENT_WORDS[event.action] : "Claim updated"}</span>
                {event.source === "simulated" && <StatusPill tone="warning">Test</StatusPill>}
                {versions.length > 1 && version && <span className="text-fg-muted">Version {version}</span>}
              </div>
              {typeof event.detail.reason === "string" && event.detail.reason && <p>{event.detail.reason}</p>}
            </div>
            <div className="flex flex-wrap gap-x-2 text-fg-muted">
              <span>{team.get(event.actor_id) ?? "Unknown staff member"}</span>
              <time dateTime={event.created_at}>{when(event.created_at)}</time>
            </div>
          </li>
        );
      })}
    </ol>
  );
  return (
    <More label="History">
      <div className="flex flex-col gap-3 text-sm" data-testid="claim-history">
        {events.length > 0 && entries(events.slice(0, 5))}
        {events.length > 5 && <More label="Show more">{entries(events.slice(5))}</More>}
        {links.map((v) => <Link key={v.id} href={`/insurance/claims/${v.id}`} className="inline-flex min-h-11 items-center underline underline-offset-2">{claimName(v)}</Link>)}
      </div>
    </More>
  );
}
