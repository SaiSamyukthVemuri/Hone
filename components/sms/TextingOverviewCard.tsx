import { useId, type ReactNode } from "react";
import { PendingLink } from "@/components/pending-link";
import { Card } from "@/components/ui/card";
import { buttonClasses } from "@/components/ui/button";
import { SectionLabel } from "@/components/ui/section-label";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import {
  TEXT_MESSAGES_HREF,
  TEXT_NUMBER_HREF,
  displayTextNumber,
  type TextMessageLine,
  type TextingOverview,
  type TextingState,
  type TextingStep,
} from "@/lib/sms/texting-overview";
import type { TextMessagesPart } from "./TextMessagesParts";

const PILL: Record<TextingState, { word: string; tone: StatusTone }> = {
  active: { word: "On", tone: "success" },
  practice: { word: "Test only", tone: "info" },
  messages_off: { word: "Off", tone: "neutral" },
  not_live_yet: { word: "Waiting", tone: "info" },
  not_set_up: { word: "Not set up", tone: "neutral" },
  setting_up: { word: "In progress", tone: "info" },
  setup_stopped: { word: "Needs you", tone: "warning" },
  details_needed: { word: "Needs you", tone: "warning" },
  waiting_for_approval: { word: "Waiting", tone: "info" },
  changes_needed: { word: "Needs you", tone: "warning" },
  declined: { word: "Needs you", tone: "warning" },
  suspended: { word: "Stopped", tone: "danger" },
  paused: { word: "Paused", tone: "warning" },
  unavailable: { word: "Not checked", tone: "neutral" },
};

const WHO: Record<TextingStep["who"], string> = { you: "You", hone: "Hone", carrier: "Phone carrier" };
const PART_HREF: Record<TextMessagesPart, string> = { number: TEXT_NUMBER_HREF, messages: TEXT_MESSAGES_HREF };

function CheckMark() {
  return (
    <svg aria-hidden="true" data-confirmed-check="" viewBox="0 0 24 24" className="mt-0.5 size-4 shrink-0 text-success-fg" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.5 2.7 2.7L16 9.8" />
    </svg>
  );
}

function Fact({ name, confirmed = false, children }: { name: string; confirmed?: boolean; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <SectionLabel as="dt">{name}</SectionLabel>
      <dd className="mt-1 flex items-start gap-1.5 text-sm text-fg">
        {confirmed && <CheckMark />}
        <span className="min-w-0 break-words">{children}</span>
      </dd>
    </div>
  );
}

function StepLink({ step, part }: { step: TextingStep; part: TextMessagesPart }) {
  if (!step.link || step.link.href === PART_HREF[part]) return null;
  return (
    <PendingLink href={step.link.href} pendingLabel="Loading settings…" className={buttonClasses({ variant: "secondary", size: "sm" })}>
      {step.link.label}
    </PendingLink>
  );
}

function Steps({ steps, part }: { steps: TextingStep[]; part: TextMessagesPart }) {
  return (
    <ol className="mt-2 flex flex-col divide-y divide-line">
      {steps.map((step) => (
        <li key={step.text} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 text-sm">
          <p className="min-w-0 flex-1 basis-56">
            <span className="font-medium">{WHO[step.who]}:</span> {step.text}
          </p>
          <StepLink step={step} part={part} />
        </li>
      ))}
    </ol>
  );
}

function textWord(message: TextMessageLine, delivers: boolean): string {
  if (!message.textOn) return "Text off";
  return delivers ? "Text on" : "Text on, not sending yet";
}

const NUMBER_KIND: Record<TextingOverview["number"]["kind"], string> = {
  own: "Your own number",
  shared: "Hone's shared number",
  none: "None yet",
};

function numberWords({ kind, phone }: TextingOverview["number"]): string {
  return phone ? `${NUMBER_KIND[kind]}, ${displayTextNumber(phone)}` : NUMBER_KIND[kind];
}

function Headline({ overview, id }: { overview: TextingOverview; id: string }) {
  const pill = PILL[overview.state];
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={id} className="text-base font-semibold text-fg">
          {overview.headline}
        </h3>
        <StatusPill tone={pill.tone}>{pill.word}</StatusPill>
      </div>
      <p className="mt-1 text-sm text-fg-muted">{overview.summary}</p>
    </>
  );
}

export function TextingOverviewCard({ overview }: { overview: TextingOverview }) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-testid="texting-overview" data-texting-state={overview.state}>
      <Card className="flex flex-col gap-5">
        <div>
          <Headline overview={overview} id={id} />
        </div>
        <dl className="grid gap-4 sm:grid-cols-3">
          <Fact name="Can a text reach clients now" confirmed={overview.delivers}>
            {overview.delivers ? "Yes" : overview.state === "unavailable" ? "Not known" : "No"}
          </Fact>
          <Fact name={overview.delivers ? "Sending from" : "Number"}>{numberWords(overview.number)}</Fact>
          <Fact name="Approval" confirmed={overview.approval.confirmed}>
            {overview.approval.label}
          </Fact>
        </dl>
        {overview.steps.length > 0 && (
          <div>
            <h4 className="text-sm font-semibold text-fg">What is left</h4>
            <Steps steps={overview.steps} part="number" />
          </div>
        )}
        <div>
          <h4 className="text-sm font-semibold text-fg">What gets sent</h4>
          <ul className="mt-2 flex flex-col divide-y divide-line">
            {overview.messages.map((message) => (
              <li key={message.id} data-text-message={message.id} className="grid gap-x-4 gap-y-0.5 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
                <p className="min-w-0">
                  <span className="font-medium">{message.label}</span>
                  <span className="block text-fg-muted">{textWord(message, overview.delivers)}</span>
                </p>
                <p className="min-w-0 text-fg-muted">{message.email}</p>
              </li>
            ))}
          </ul>
          <PendingLink href={TEXT_MESSAGES_HREF} pendingLabel="Loading settings…" className={buttonClasses({ variant: "secondary", size: "sm", className: "mt-2" })}>
            Change what gets sent
          </PendingLink>
        </div>
      </Card>
    </section>
  );
}

export function TextingSendNotice({ overview }: { overview: TextingOverview }) {
  const id = useId();
  const on = overview.messages.filter((message) => message.textOn).length;
  const blocked = on > 0 && !overview.delivers && overview.state !== "unavailable";
  return (
    <section aria-labelledby={id} data-testid="texting-send-notice" data-texting-state={overview.state}>
      <Card>
        <Headline overview={overview} id={id} />
        {blocked && (
          <p className="mt-2 text-sm font-medium text-fg">
            {on === 1 ? "1 text is turned on, but it cannot be sent yet." : `${on} texts are turned on, but none can be sent yet.`}
          </p>
        )}
        {overview.steps.length > 0 && <Steps steps={overview.steps} part="messages" />}
      </Card>
    </section>
  );
}
