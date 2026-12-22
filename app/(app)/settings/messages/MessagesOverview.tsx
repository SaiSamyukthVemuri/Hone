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

const EDITOR = "/settings/messages/email-templates";

const STATUS_WORD: Record<ChannelStatus, string> = { on: "On", off: "Off", always: "Always", not_available: "Not available" };
const STATUS_TONE: Record<ChannelStatus, StatusTone> = { on: "success", off: "neutral", always: "info", not_available: "neutral" };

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

function EditTemplate({ templateKey, name }: { templateKey: TemplateKey; name: string }) {
  return (
    <PendingLink
      href={`${EDITOR}?template=${templateKey}`}
      pendingLabel="Opening the email editor…"
      aria-label={`Edit template: ${name}`}
      className={buttonClasses({ variant: "secondary", size: "sm" })}
    >
      Edit
    </PendingLink>
  );
}

const ROW = "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 py-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_8.5rem] md:gap-6";
const ROW_END = "col-start-2 row-start-1 md:col-start-3 md:justify-self-end";

function ModeRow({ id, dataKey, name, templateName, when, note, mode, label, templateKey }: {
  id: string;
  templateName?: string;
  dataKey: "data-message" | "data-timing";
  name: string;
  when: ReactNode;
  note?: string | null;
  mode: ModeChoice;
  label: string;
  templateKey: TemplateKey;
}) {
  return (
    <li className={ROW} {...{ [dataKey]: id }}>
      <div className="min-w-0">
        <h4 className="text-sm font-medium text-fg">{name}</h4>
        <p className="mt-0.5 text-sm text-fg-muted" data-outcome={dataKey === "data-timing" ? "" : undefined}>
          {when}
        </p>
        {note && <p className="mt-1 text-xs text-fg-muted">{note}</p>}
      </div>
      <div className="col-span-2 flex min-w-0 flex-col items-start gap-1 md:col-span-1 md:col-start-2">
        <ChannelModeSelect notification={mode.notification} initial={mode.value} label={label} />
        <TextTest sample={mode.sampleText} />
      </div>
      <div className={ROW_END}>
        <EditTemplate templateKey={templateKey} name={templateName ?? name} />
      </div>
    </li>
  );
}

function Row({ row }: { row: MessageRow }) {
  if (row.mode && row.templateKey) {
    return (
      <ModeRow id={row.id} dataKey="data-message" name={row.name} when={row.when} note={row.note} mode={row.mode}
        label={`How the ${row.name.toLowerCase()} is sent`} templateKey={row.templateKey} />
    );
  }
  return (
    <li className={ROW} data-message={row.id}>
      <div className="min-w-0">
        <h4 className="text-sm font-medium text-fg">{row.name}</h4>
        <p className="mt-0.5 text-sm text-fg-muted">{row.when}</p>
        {row.note && <p className="mt-1 text-xs text-fg-muted">{row.note}</p>}
      </div>
      <div className="col-span-2 flex flex-wrap items-start gap-x-5 gap-y-1 md:col-span-1 md:col-start-2">
        {row.email?.switchKey ? (
          <EmailSwitch switchKey={row.email.switchKey} initial={row.email.status === "on"} label={`${row.name} email`} />
        ) : row.email ? (
          <span className="inline-flex min-h-11 items-center pointer-fine:min-h-0">
            <Channel name="Email" status={row.email.status} />
          </span>
        ) : null}
        {row.text && <TextStatus text={row.text} />}
      </div>
      <div className={ROW_END}>
        {row.templateKey ? (
          <EditTemplate templateKey={row.templateKey} name={row.name} />
        ) : row.manage ? (
          <PendingLink href={row.manage.href} pendingLabel="Opening settings…" className={buttonClasses({ variant: "secondary", size: "sm" })}>
            {row.manage.label}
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

export function MessagesOverview({ overview }: { overview: Overview }) {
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
            <ModeRow key={timing.id} id={timing.id} dataKey="data-timing" name={timing.label} templateName={`Reminder, ${timing.label.toLowerCase()}`} when={timing.outcome} mode={timing.mode}
              label={`How the reminder ${timing.label.toLowerCase()} is sent`} templateKey={overview.reminderTemplate} />
          ))}
          <Row row={overview.intakeReminder} />
        </ul>
        <p className="text-xs text-fg-muted">Texts come from Hone&apos;s shared number and only reach clients who agreed to texts and haven&apos;t replied STOP. Reminder texts wait until 8 am to 9 pm studio time.</p>
      </Section>

      <Section id="messages-required" title="Required messages" lead="Sent whenever the event happens, so clients always know where they stand.">
        <ul className="divide-y divide-line">
          {overview.required.map((row) => (
            <Row key={row.id} row={row} />
          ))}
        </ul>
      </Section>

      <Section id="messages-optional" title="Optional messages" lead="Your studio chooses whether these go out.">
        <ul className="divide-y divide-line">
          {overview.optional.map((row) => (
            <Row key={row.id} row={row} />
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
