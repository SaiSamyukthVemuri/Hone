export type NextActionInput = {
  status: string;
  clientId: string;
  appointmentId: string;
  hasHistory: boolean;
  sessionId: string | null;
  hasChartedArea: boolean;
  hasEnded?: boolean;
};

export type NextAction = {
  label:
    | "Review Before Today"
    | "Open client"
    | "Chart appointment"
    | "Continue charting"
    | "View session"
    | "Finish visit";
  href: string;
  chip: "Charting needed" | "Charted" | "Not finished" | null;
};

export function resolveNextAction(input: NextActionInput): NextAction {
  const clientHref = `/clients/${input.clientId}`;

  if (input.sessionId) {
    if (input.status === "confirmed" && input.hasEnded === true) {
      return {
        label: "Finish visit",
        href: `${clientHref}/sessions/${input.sessionId}`,
        chip: "Not finished",
      };
    }
    if (input.hasChartedArea) {
      return {
        label: "View session",
        href: `${clientHref}/sessions/${input.sessionId}`,
        chip: "Charted",
      };
    }
    return {
      label: "Continue charting",
      href: `${clientHref}/sessions/${input.sessionId}`,
      chip: input.status === "completed" ? "Charting needed" : null,
    };
  }

  if (input.status === "completed") {
    return {
      label: "Chart appointment",
      href: `${clientHref}/sessions/new?appointment_id=${input.appointmentId}`,
      chip: "Charting needed",
    };
  }

  if (input.status === "cancelled" || input.status === "no_show") {
    return { label: "Open client", href: clientHref, chip: null };
  }

  if (input.hasHistory) {
    return { label: "Review Before Today", href: clientHref, chip: null };
  }
  return { label: "Open client", href: clientHref, chip: null };
}
