import type { StatusTone } from "@/components/ui/status-pill";

export const SUPPORT_PARTS = {
  schedule: { label: "Schedule", shows: "Appointment times, length, status and practitioner." },
  settings: { label: "Services and settings", shows: "Services, prices, opening hours, booking and message settings." },
  messages: { label: "Messages sent", shows: "What kind of email or text went out, when, and if it arrived. No recipients and no text." },
} as const;
export const TYPED_NAMES = "Names the studio typed itself, such as service names, appear as written.";
export type SupportPart = keyof typeof SUPPORT_PARTS;
export const PART_KEYS = Object.keys(SUPPORT_PARTS) as SupportPart[];
export const isSupportPart = (value: unknown): value is SupportPart => typeof value === "string" && Object.hasOwn(SUPPORT_PARTS, value);

export const SUPPORT_LENGTHS = { 30: "30 minutes", 120: "2 hours", 1440: "24 hours" } as const;
export type SupportLength = keyof typeof SUPPORT_LENGTHS;
export const isSupportLength = (value: unknown): value is SupportLength => typeof value === "number" && Object.hasOwn(SUPPORT_LENGTHS, value);

export const REASON_MIN = 10;
export const REASON_MAX = 500;

export const SUPPORT_STATES = {
  waiting: { label: "Waiting for an answer", tone: "warning" },
  open: { label: "Open", tone: "success" },
  refused: { label: "Refused", tone: "neutral" },
  withdrawn: { label: "Taken back by Hone", tone: "neutral" },
  unanswered: { label: "Not answered", tone: "neutral" },
  stopped: { label: "Stopped", tone: "neutral" },
  ended: { label: "Ended", tone: "neutral" },
} as const satisfies Record<string, { label: string; tone: StatusTone }>;
export type SupportState = keyof typeof SUPPORT_STATES;

export type SupportSession = {
  id: string;
  operator: string;
  reason: string;
  parts: SupportPart[];
  minutes: SupportLength;
  state: SupportState;
  askedAt: string;
  answerBy: string;
  answeredAt: string | null;
  endsAt: string | null;
  stoppedAt: string | null;
  answeredBy: string | null;
  stoppedBy: string | null;
  stoppedSide: "studio" | "hone" | null;
  views: { part: SupportPart; at: string }[];
};
export type SupportHistory = { sessions: SupportSession[]; more: boolean };

const PAGE = 20;
const text = (value: unknown) => (typeof value === "string" ? value : null);

// Constraint: an unreadable row throws, so the history never looks shorter than it is.
export function supportHistory(data: unknown): SupportHistory {
  if (!Array.isArray(data)) throw new Error("support_history_unreadable");
  const sessions = (data as Record<string, unknown>[]).map((row): SupportSession => {
    const minutes = row.minutes, state = row.state as string, parts = row.parts, views = row.views;
    const id = text(row.id), operator = text(row.operator), reason = text(row.reason), askedAt = text(row.asked_at), answerBy = text(row.answer_by);
    if (!id || !operator || !reason || !askedAt || !answerBy || !isSupportLength(minutes) || !Object.hasOwn(SUPPORT_STATES, state)
      || !Array.isArray(parts) || !parts.every(isSupportPart) || !Array.isArray(views)) throw new Error("support_history_unreadable");
    const answeredAt = text(row.answered_at), stoppedAt = text(row.stopped_at), answeredBy = text(row.answered_by), stoppedBy = text(row.stopped_by);
    if (!answeredAt !== !answeredBy || !stoppedAt !== !stoppedBy) throw new Error("support_history_unreadable");
    return {
      id, operator, reason, askedAt, answerBy, minutes, parts, state: state as SupportState,
      answeredAt, answeredBy, endsAt: text(row.ends_at), stoppedAt, stoppedBy,
      stoppedSide: row.stopped_side === "studio" || row.stopped_side === "hone" ? row.stopped_side : null,
      views: (views as { part: SupportPart; at: string }[]).map(({ part, at }) => ({ part, at })),
    };
  });
  return { sessions: sessions.slice(0, PAGE), more: sessions.length > PAGE };
}

export const isLive = (session: Pick<SupportSession, "state">) => session.state === "waiting" || session.state === "open";
export const partList = (parts: readonly SupportPart[]) => PART_KEYS.filter((part) => parts.includes(part)).map((part) => SUPPORT_PARTS[part].label).join(", ");
export const readBefore = (value: unknown): string | null => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null);
