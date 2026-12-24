import { formatInZone } from "./tz";

export const SAME_DAY_ACK_FIELD = "same_day_ack";
export const SAME_DAY_CODE = "same_day";
export const SAME_DAY_FALLBACK_ERROR =
  "There's already another appointment on this day. Choose another time, or confirm to keep both.";

export type SameDayAudience = "client" | "staff";

export type SameDayAppointment = {
  startsAt: string;
  durationMinutes: number;
  serviceName?: string | null;
};

export type SameDayWarning = {
  localDate: string;
  timezone: string;
  proposed: { startsAt: string; durationMinutes: number };
  existing: SameDayAppointment[];
  ack: string;
};

export type SameDayLine = { label: string; time: string; duration: string; detail: string | null };

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`;
}

export function describeSameDay(warning: SameDayWarning, audience: SameDayAudience) {
  const time = (iso: string) =>
    formatInZone(new Date(iso), warning.timezone, "en-US", { hour: "numeric", minute: "2-digit" });
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date(`${warning.localDate}T12:00:00Z`));
  const existing = warning.existing.length;
  return {
    title: audience === "client" ? `You already have an appointment on ${day}` : `This client already has an appointment on ${day}`,
    description:
      existing === 1
        ? "Check both times before you continue. You can keep both appointments or choose another time."
        : `There are already ${existing} appointments that day. You can keep them all or choose another time.`,
    lines: [
      {
        label: audience === "client" ? "New appointment" : "This booking",
        time: time(warning.proposed.startsAt),
        duration: formatDuration(warning.proposed.durationMinutes),
        detail: null,
      },
      ...warning.existing.map<SameDayLine>((e) => ({
        label: "Already booked",
        time: time(e.startsAt),
        duration: formatDuration(e.durationMinutes),
        detail: e.serviceName ?? null,
      })),
    ] satisfies SameDayLine[],
  };
}
