import type { ReactNode } from "react";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { cx } from "@/components/ui/control-base";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import type { TemplateKey } from "@/lib/email/render/registry";
import type { ChannelStatus, MessageRow, MessagesOverview as Overview, TextChannel } from "@/lib/messages/overview";
import { ChannelModeSelect, TextTest } from "./ChannelModeSelect";
import { EmailSwitch } from "./EmailSwitch";
import type { ModeChoice } from "@/lib/messages/overview";
import { TEXTS_BEING_PREPARED } from "@/lib/sms/new-studio-texts";

const EDITOR = "/settings/messages/email-templates";

const STATUS_WORD: Record<ChannelStatus, string> = { on: "On", off: "Off", always: "Always", not_available: "Not available" };
const STATUS_TONE: Record<ChannelStatus, StatusTone> = { on: "success", off: "neutral", always: "info", not_available: "neutral" };

export type TestSendState = { available: true } | { available: false; reason: string };

function Channel({ name, status }: { name: string; status: ChannelStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      <span className="text-fg-muted">{name}</span>
      <StatusPill tone={STATUS_TONE[status]}>{STATUS_WORD[status]}</StatusPill>
    </span>
  );
}

function TextStatus({ text }: { text: TextChannel }) {
  return (
    <span className="flex flex-col items-start gap-0.5">
      <Channel name="Text" status={text.status} />
      <PendingLink href={text.manageHref} pendingLabel="Opening text settings…" className="inline-flex min-h-11 items-center text-xs text-fg-muted underline underline-offset-4 pointer-fine:min-h-0">
        Change texts
      </PendingLink>
    </span>
  );
}

function TemplateActions({ templateKey, name, test }: { templateKey: TemplateKey; name: string; test: TestSendState }) {
  const href = `${EDITOR}?template=${templateKey}`;
  const link = buttonClasses({ variant: "secondary", size: "sm" });
  return (
    <div className="flex flex-wrap items-center gap-2" aria-label={`${name} email`} role="group">
      <PendingLink href={href} pendingLabel="Opening the email editor…" className={link}>
        Edit template
      </PendingLink>
      <PendingLink href={href} pendingLabel="Opening the email preview…" className={buttonClasses({ variant: "quiet", size: "sm" })}>
        Preview
      </PendingLink>
      {test.available ? (
        <PendingLink href={href} pendingLabel="Opening test sending…" className={buttonClasses({ variant: "quiet", size: "sm" })}>
          Send test
        </PendingLink>
      ) : (
        <button type="button" disabled title={test.reason} className={buttonClasses({ variant: "quiet", size: "sm" })}>
          Send test
        </button>
      )}
    </div>
  );
}

function ModeControls({ mode, label, manageHref }: { mode: ModeChoice; label: string; manageHref: string }) {
  if (!mode.modes.includes("sms")) {
    return (
      <span className="flex w-full flex-col items-start gap-1">
        <ChannelModeSelect notification={mode.notification} initial={mode.value} modes={mode.modes} label={label} />
        <span className="text-xs text-fg-muted">{TEXTS_BEING_PREPARED}</span>
      </span>
    );
  }
  return (
    <span className="flex w-full flex-col items-start gap-1">
      <ChannelModeSelect notification={mode.notification} initial={mode.value} modes={mode.modes} label={label} />
      <TextTest sample={mode.sampleText} />
      <PendingLink href={manageHref} pendingLabel="Opening text settings…" className="inline-flex min-h-11 items-center text-xs text-fg-muted underline underline-offset-4 pointer-fine:min-h-0">
        Text setup
      </PendingLink>
    </span>
  );
}

const MODE_ROW = "grid gap-3 py-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,2fr)] md:items-start md:gap-6";

function ModeRow({ id, dataKey, name, actionsName, when, note, mode, label, manageHref, templateKey, test }: {
  id: string;
  actionsName?: string;
  dataKey: "data-message" | "data-timing";
  name: string;
  when: ReactNode;
  note?: string | null;
  mode: ModeChoice;
  label: string;
  manageHref: string;
  templateKey: TemplateKey;
  test: TestSendState;
}) {
  return (
    <li className={MODE_ROW} {...{ [dataKey]: id }}>
      <div className="min-w-0">
        <h4 className="text-sm font-medium text-fg">{name}</h4>
        <p className="mt-0.5 text-sm text-fg-muted" data-outcome={dataKey === "data-timing" ? "" : undefined}>
          {when}
        </p>
        {note && <p className="mt-1 text-xs text-fg-muted">{note}</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <ModeControls mode={mode} label={label} manageHref={manageHref} />
        <TemplateActions templateKey={templateKey} name={actionsName ?? name} test={test} />
      </div>
    </li>
  );
}

function Row({ row, test }: { row: MessageRow; test: TestSendState }) {
  if (row.mode && row.text && row.templateKey) {
    return (
      <ModeRow id={row.id} dataKey="data-message" name={row.name} when={row.when} note={row.note} mode={row.mode}
        label={`How the ${row.name.toLowerCase()} is sent`} manageHref={row.text.manageHref} templateKey={row.templateKey} test={test} />
    );
  }
  return (
    <li className="grid gap-3 py-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] md:items-start md:gap-6" data-message={row.id}>
      <div className="min-w-0">
        <h4 className="text-sm font-medium text-fg">{row.name}</h4>
        <p className="mt-0.5 text-sm text-fg-muted">{row.when}</p>
        {row.note && <p className="mt-1 text-xs text-fg-muted">{row.note}</p>}
      </div>
      <div className="flex flex-wrap items-start gap-x-5 gap-y-1">
        {row.email?.switchKey ? (
          <EmailSwitch switchKey={row.email.switchKey} initial={row.email.status === "on"} label={`${row.name} email`} />
        ) : row.email ? (
          <span className="inline-flex min-h-11 items-center pointer-fine:min-h-0">
            <Channel name="Email" status={row.email.status} />
          </span>
        ) : null}
        {row.text ? <TextStatus text={row.text} /> : <Channel name="Text" status="not_available" />}
      </div>
      <div className="md:justify-self-end">
        {row.templateKey && row.email?.status !== "not_available" ? (
          <TemplateActions templateKey={row.templateKey} name={row.name} test={test} />
        ) : row.manage ? (
          <PendingLink href={row.manage.href} pendingLabel="Opening settings…" className={buttonClasses({ variant: "secondary", size: "sm" })}>
            {row.manage.label}
          </PendingLink>
        ) : row.templateKey ? (
          <PendingLink href={`${EDITOR}?template=${row.templateKey}`} pendingLabel="Opening the email editor…" className={buttonClasses({ variant: "quiet", size: "sm" })}>
            Edit template
          </PendingLink>
        ) : (
          <p className="text-xs text-fg-muted md:text-right">Not editable yet</p>
        )}
      </div>
    </li>
  );
}

function Section({ id, title, lead, children }: { id: string; title: string; lead: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1">
      <h3 id={id} className="text-base font-semibold tracking-tight text-fg">
        {title}
      </h3>
      <p className="text-sm text-fg-muted">{lead}</p>
      {children}
    </section>
  );
}

export function MessagesOverview({ overview, test }: { overview: Overview; test: TestSendState }) {
  return (
    <div className="flex flex-col gap-10">
      <div className="flex flex-col gap-1 rounded-lg border border-line px-4 py-3" data-templates-active={overview.templatesActive}>
        <span className="flex items-center gap-2 text-sm font-medium text-fg">
          New email designs
          <StatusPill tone={overview.templatesActive ? "success" : "neutral"}>{overview.templatesActive ? "Active" : "Not active yet"}</StatusPill>
        </span>
        <p className="text-sm text-fg-muted">
          {overview.templatesActive
            ? "Clients get the emails you publish in the editor."
            : "Clients get Hone's current emails. What you edit, preview and test here is used once new emails are switched on for your studio."}
        </p>
      </div>
      <Section id="messages-reminders" title="Reminders" lead="Optional. Choose when clients are reminded before an appointment.">
        <ul className="divide-y divide-line">
          {overview.timings.map((timing) => (
            <ModeRow key={timing.id} id={timing.id} dataKey="data-timing" name={timing.label} actionsName={`Reminder, ${timing.label.toLowerCase()}`} when={timing.outcome} mode={timing.mode}
              label={`How the reminder ${timing.label.toLowerCase()} is sent`} manageHref={timing.text.manageHref} templateKey={overview.reminderTemplate} test={test} />
          ))}
          <Row row={overview.intakeReminder} test={test} />
        </ul>
        <p className="text-xs text-fg-muted">Texts come from Hone&apos;s shared number and only reach clients who agreed to texts and haven&apos;t replied STOP. Reminder texts wait until 8 am to 9 pm studio time.</p>
      </Section>

      <Section id="messages-required" title="Required messages" lead="Sent whenever the event happens, so clients always know where they stand.">
        <ul className="divide-y divide-line">
          {overview.required.map((row) => (
            <Row key={row.id} row={row} test={test} />
          ))}
        </ul>
      </Section>

      <Section id="messages-optional" title="Optional messages" lead="Your studio chooses whether these go out.">
        <ul className="divide-y divide-line">
          {overview.optional.map((row) => (
            <Row key={row.id} row={row} test={test} />
          ))}
        </ul>
      </Section>

      <Section id="messages-promotional" title="Promotional and rebooking" lead="Kept apart from appointment messages.">
        <p className={cx("mt-3 rounded-lg border border-dashed border-line px-4 py-4 text-sm text-fg-muted")}>
          Hone doesn&apos;t send promotional or rebooking messages. If they are added, they will have their own consent and unsubscribe, separate from appointment messages.
        </p>
      </Section>

    </div>
  );
}
