import type { StatusTone } from "@/components/ui/status-pill";
import { displayTextNumber, textingOverview, type TextingFacts, type TextingState } from "@/lib/sms/texting-overview";

export type TextingGroup = "ready" | "waiting" | "trouble" | "off";
// Constraint: the state comes from the owner's own texting page, so Hone and the owner never read two answers.
const STATES: Record<TextingState, readonly [TextingGroup, string]> = {
  active: ["ready", "Sending"],
  practice: ["ready", "Practice only"],
  messages_off: ["off", "All texts switched off by the studio"],
  not_live_yet: ["off", "Approved, sending is not switched on here"],
  not_set_up: ["off", "Not set up"],
  setting_up: ["waiting", "Number being set up"],
  details_needed: ["waiting", "Owner has to finish the details"],
  waiting_for_approval: ["waiting", "Waiting for approval"],
  setup_stopped: ["trouble", "Setup stopped"],
  changes_needed: ["trouble", "Carrier asked for changes"],
  can_turn_on: ["off", "Owner has not turned texts on"],
  needs_plan: ["off", "No running plan"],
  suspended: ["trouble", "Suspended by the carrier"],
  paused: ["trouble", "Paused by Hone"],
  unavailable: ["trouble", "Could not be read"],
};
const AT_LIMIT = { day: ["trouble", "Stopped at today's limit"], month: ["trouble", "Stopped at this month's limit"] } as const;
export const TONES: Record<TextingGroup, StatusTone> = { ready: "success", waiting: "warning", trouble: "danger", off: "neutral" };
const COUNTRY = { CA: "Canada", US: "United States", missing: "Not known", read_failed: "Not known" } as const;

export type TextingUse = { today: number; month: number; usd: number; failed: number };
export type TextingRow = { studioId: string; studio: string; country: "CA" | "US" | null; place: string; number: string | null; own: boolean; group: TextingGroup; label: string; reason: string | null; use: TextingUse; paused: boolean; listed: boolean };
export function textingRow(studioId: string, studio: string, facts: TextingFacts, use: TextingUse, listed: boolean): TextingRow {
  const standing = textingOverview(facts);
  const [group, label] = standing.state === "active" && facts.limit ? AT_LIMIT[facts.limit] : STATES[standing.state];
  const phone = standing.sendingFrom?.phone ?? (facts.sender !== "unreadable" ? facts.sender?.phoneNumber : null) ?? null;
  const reason = standing.state === "changes_needed" ? facts.carrierReason : null;
  return {
    studioId, studio, country: facts.country === "CA" || facts.country === "US" ? facts.country : null, place: COUNTRY[facts.country],
    number: phone ? displayTextNumber(phone) : null, own: standing.sendingFrom ? standing.sendingFrom.kind === "own" : phone !== null, group, label, reason, use, paused: facts.pause === "paused", listed,
  };
}
const ORDER: readonly TextingGroup[] = ["trouble", "waiting", "ready", "off"];
export const sortRows = (rows: readonly TextingRow[]) => [...rows].sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || a.studio.localeCompare(b.studio));