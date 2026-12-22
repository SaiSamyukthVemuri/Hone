import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Explain } from "@/components/ui/explain";
import { Panel } from "@/components/ui/panel";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import type { ChannelView, JourneyView as View, StepView } from "@/lib/message-preview/copy";

const TONE: Record<ChannelView["status"], StatusTone> = { Sent: "success", Backup: "info", "You send it": "info", Off: "neutral", "Not sent": "neutral" };

function Channel({ channel }: { channel: ChannelView }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-x-3 gap-y-1 sm:grid-cols-[11rem_minmax(0,1fr)]">
      <dt className="flex flex-wrap items-center gap-2 text-sm font-medium">
        {channel.label}
        <StatusPill tone={TONE[channel.status]}>{channel.status}</StatusPill>
      </dt>
      <dd className="text-sm text-fg-muted">
        {channel.detail}
        {channel.link ? (
          <>
            {" "}
            <PendingLink href={channel.link.href} pendingLabel="Loading settings…" className={cx("relative -my-3 inline-flex min-h-[44px] items-center rounded-sm font-medium text-fg underline underline-offset-2", FOCUS_RING)}>
              {channel.link.label}
            </PendingLink>
          </>
        ) : null}
      </dd>
    </div>
  );
}

function Step({ step }: { step: StepView }) {
  return (
    <li className="flex flex-col gap-2 border-t border-line py-4 first:border-t-0 first:pt-0 last:pb-0" data-testid={`message-step-${step.id}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h3 className="text-base font-medium">{step.title}</h3>
        {step.when ? <p className="text-xs text-fg-muted">{step.when}</p> : null}
      </div>
      <dl className="flex flex-col gap-2">
        {step.channels.map((c) => <Channel key={c.label} channel={c} />)}
      </dl>
      {step.includes ? <p className="text-sm">{step.includes}</p> : null}
      {step.gap ? <p className="text-sm font-medium text-warning-fg">{step.gap}</p> : null}
      {step.needs.length ? (
        <Explain summary={step.channels.some((c) => c.label === "Text" && c.status === "Sent") ? "What it needs, and if the text cannot go" : "What it needs"}>
          <ul className="flex list-disc flex-col gap-1 pl-4">
            {step.needs.map((n) => <li key={n}>{n}</li>)}
          </ul>
        </Explain>
      ) : null}
    </li>
  );
}

export function JourneyView({ view }: { view: View }) {
  if (!view.open) {
    return (
      <EmptyState
        title={view.title}
        description={view.description}
        headingLevel={2}
        action={view.link ? <PendingLink href={view.link.href} pendingLabel="Loading settings…" className={buttonClasses()}>{view.link.label}</PendingLink> : undefined}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {view.groups.map((g) => (
        <Panel key={g.id} title={g.title}>
          <ol className="flex flex-col">
            {g.steps.map((s) => <Step key={s.id} step={s} />)}
          </ol>
        </Panel>
      ))}
    </div>
  );
}
