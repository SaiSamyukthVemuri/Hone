import type { StatusTone } from "@/components/ui/status-pill";
import type { StudioClass } from "@/lib/commercial/agreement";
import type { StudioFacts, StudioSubscription } from "./console-reads";

export const LIFECYCLES = {
  created: { label: "Created", tone: "neutral" },
  invited: { label: "Invited", tone: "info" },
  active: { label: "Active", tone: "success" },
  unpaid: { label: "Waiting for payment", tone: "warning" },
  ending: { label: "Ending", tone: "warning" },
  paused: { label: "Paused", tone: "danger" },
  ended: { label: "Ended", tone: "neutral" },
  suspended: { label: "Suspended", tone: "danger" },
  archived: { label: "Archived", tone: "neutral" },
  unknown: { label: "Unknown", tone: "warning" },
} as const satisfies Record<string, { label: string; tone: StatusTone }>;
export type LifecycleKey = keyof typeof LIFECYCLES;
export type Lifecycle = { key: LifecycleKey; stopsAt: string | null };
export const closedAs = ({ key }: Lifecycle) => (key === "suspended" || key === "archived" ? key : null);

export const SOON_DAYS = 14;
const DAY = 86_400_000;

export type LifecycleInput = {
  closed?: { kind: "suspended" | "archived"; at: string } | null | "unknown";
  ownerJoined: boolean;
  invited: boolean;
  kind: StudioClass["key"];
  facts: StudioFacts | null;
  subscription: Pick<StudioSubscription, "cancelAt" | "status" | "decides"> | null | "unknown";
};

// Constraint: one unread fact makes the state unknown; it never reads as active.
export function studioLifecycle({ closed = null, ownerJoined, invited, kind, facts, subscription }: LifecycleInput, now: number): Lifecycle {
  if (closed && closed !== "unknown") return { key: closed.kind, stopsAt: closed.at };
  if (closed === "unknown" || !facts || subscription === "unknown" || kind === "unreadable") return { key: "unknown", stopsAt: null };
  const stopsAt = facts.newWorkStopsAt;
  if (ownerJoined && (kind === "standard" || kind === "one_dollar")) return { key: "unpaid", stopsAt };
  if (stopsAt && Date.parse(stopsAt) <= now) return { key: subscription?.decides && subscription.status === "paused" ? "paused" : "ended", stopsAt };
  if (!ownerJoined) return { key: invited ? "invited" : "created", stopsAt: null };
  if (subscription?.decides && subscription.cancelAt) return { key: "ending", stopsAt: subscription.cancelAt };
  if (stopsAt && (kind === "ending" || (kind === "free_until" && Date.parse(stopsAt) - now <= SOON_DAYS * DAY))) return { key: "ending", stopsAt };
  return { key: "active", stopsAt: null };
}
