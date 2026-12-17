export type NotificationText = { title: string; body: string };

export function buildBookedText(input: { clientName: string; serviceName: string; dayLabel: string; timeLabel: string }): NotificationText {
  return {
    title: "New booking",
    body: `${input.clientName} booked ${input.serviceName} for ${input.dayLabel} at ${input.timeLabel}.`,
  };
}

export function buildRescheduledText(input: { clientName: string; fromLabel: string; toLabel: string }): NotificationText {
  return {
    title: "Appointment rescheduled",
    body: `${input.clientName} rescheduled from ${input.fromLabel} to ${input.toLabel}.`,
  };
}

export function buildIntakeSubmittedText(input: { clientName: string | null }): NotificationText {
  const name = input.clientName?.trim();
  return {
    title: "Intake submitted",
    body: name ? `${name} submitted an intake form.` : "A client submitted an intake form.",
  };
}

export function buildCancelledText(input: {
  staffName: string | null | undefined;
  byStaff: boolean;
  clientName: string | null;
  serviceName: string;
  when: { dayLabel: string; timeLabel: string } | null;
  reasonLabel: string | null;
}): NotificationText {
  const when = input.when ? ` on ${input.when.dayLabel} at ${input.when.timeLabel}` : "";
  const reason = input.reasonLabel ? ` Reason: ${input.reasonLabel}.` : "";
  const body = input.byStaff
    ? `${input.staffName || "A team member"} cancelled ${input.clientName ? `${input.clientName}'s ` : "a client's "}${input.serviceName}${when}.${reason}`
    : `${input.clientName ?? "A client"} cancelled ${input.serviceName}${when}.${reason}`;
  return { title: "Appointment cancelled", body };
}
