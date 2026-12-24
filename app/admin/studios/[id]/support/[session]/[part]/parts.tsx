import type { ReactNode } from "react";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { EmptyState } from "@/components/ui/empty-state";
import type { MessageRow, PartData } from "@/lib/support-access/operator";
import { LIST } from "../../../../../studio-parts";

const ROW = "flex flex-wrap items-baseline gap-x-6 gap-y-1 px-4 py-3 text-sm";
const plain = (slug: string) => slug.charAt(0).toUpperCase() + slug.slice(1).replaceAll("_", " ");
const VISIT: Record<string, string> = { confirmed: "Booked", cancelled: "Canceled", completed: "Done", no_show: "No-show" };
const PURPOSE: Record<string, string> = {
  appointment_confirmation: "Booking confirmation", appointment_reminder_24h: "Reminder, 24 hours before", appointment_reminder_2h: "Reminder, 2 hours before",
};
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SETTINGS: Record<string, string> = {
  default_appointment_duration_minutes: "Usual appointment length, minutes", buffer_minutes: "Time between appointments, minutes", public_booking_horizon_months: "Clients can book ahead, months",
  client_cancellation_enabled: "Clients can cancel online", client_reschedule_enabled: "Clients can move a visit online",
  send_confirmation_emails: "Booking confirmation by email", send_24h_reminders: "24-hour reminder by email", send_2h_reminders: "2-hour reminder by email",
  send_confirmation_sms: "Booking confirmation by text", send_24h_sms_reminders: "24-hour reminder by text", send_2h_sms_reminders: "2-hour reminder by text",
};

export function SchedulePart({ data, timeZone }: { data: PartData["schedule"]; timeZone: string }) {
  if (data.rows.length === 0) return <EmptyState title="No appointments" description="From 7 days ago to 28 days ahead." />;
  return (
    <Section title="From 7 days ago to 28 days ahead">
      {data.rows.map((row, i) => (
        <li key={i} className={ROW}>
          <span className="w-52"><FormattedDateTime iso={row.starts_at} timeZone={timeZone} /></span>
          <span className="w-16 text-fg-muted">{Math.round((Date.parse(row.ends_at) - Date.parse(row.starts_at)) / 60_000)} min</span>
          <span className="min-w-0 flex-1 basis-40 break-words">{row.service ?? "No service"}{row.practitioner ? `, ${row.practitioner}` : ""}</span>
          <span>{VISIT[row.status] ?? plain(row.status)}</span>
        </li>
      ))}
    </Section>
  );
}

export function SettingsPart({ data }: { data: PartData["settings"] }) {
  return (
    <>
      <Section title="Services" empty="No services">
        {data.services.map((service, i) => (
          <li key={i} className={ROW}>
            <span className="min-w-0 flex-1 basis-48 break-words">{service.name}</span>
            <span className="w-16 text-fg-muted">{service.default_duration_minutes} min</span>
            <span className="w-20 tabular-nums">{service.price_cents === null ? "No price" : `$${(service.price_cents / 100).toFixed(2)}`}</span>
            <span className="w-16 text-fg-muted">{service.active ? "Active" : "Hidden"}</span>
          </li>
        ))}
      </Section>
      <Section title="Opening hours" empty="No opening hours">
        {data.hours.map((day) => (
          <li key={day.day_of_week} className={ROW}>
            <span className="w-28">{DAYS[day.day_of_week]}</span>
            <span>{day.is_open && day.open_time && day.close_time ? `${day.open_time.slice(0, 5)} to ${day.close_time.slice(0, 5)}` : "Closed"}</span>
          </li>
        ))}
      </Section>
      <Section title="Booking and messages">
        {Object.entries(SETTINGS).map(([key, label]) => {
          const value = data.studio[key];
          return <li key={key} className={ROW}><span className="min-w-0 flex-1 basis-48">{label}</span><span>{value === true ? "On" : value === false ? "Off" : value ?? "Not set"}</span></li>;
        })}
      </Section>
    </>
  );
}

export function MessagesPart({ data, timeZone }: { data: PartData["messages"]; timeZone: string }) {
  if (data.rows.length === 0) return <EmptyState title="No messages" description="Nothing went out in the last 30 days." />;
  const result = (row: MessageRow) => plain(row.status) + (row.skip_reason ? `: ${row.skip_reason.replaceAll("_", " ")}` : "");
  return (
    <Section title="The last 30 days">
      {data.rows.map((row, i) => (
        <li key={i} className={ROW}>
          <span className="w-52"><FormattedDateTime iso={row.created_at} timeZone={timeZone} /></span>
          <span className="w-12 text-fg-muted">{row.channel === "email" ? "Email" : "Text"}</span>
          <span className="min-w-0 flex-1 basis-40">{PURPOSE[row.purpose] ?? plain(row.purpose)}</span>
          <span className="break-words">{result(row)}</span>
        </li>
      ))}
    </Section>
  );
}

function Section({ title, empty, children }: { title: string; empty?: string; children: ReactNode[] }) {
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold tracking-tight">{title}</h2>
      {children.length === 0 ? <p className="text-sm text-fg-muted">{empty}</p> : <ul className={LIST}>{children}</ul>}
    </section>
  );
}
