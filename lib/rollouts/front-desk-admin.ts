import "server-only";
import { call, defaultRpc, errorOutcome, type Actor, type RolloutRpc } from "@/lib/rollouts/admin-commands";

// Platform-admin commands for the Front Desk (0390). The switch is the existing platform rollout under the key 'front_desk', limited by the database
// to modes off and pilot, so no operator click can turn it on for every studio. A studio is "on" when the key is in pilot mode and the studio is listed.
// The ACTOR is a parameter the server action fills from the authenticated admin session after isAdmin; nothing here reads a request. A grant or
// revoke REASON travels to the database and is stored on the grant row only: it is never logged, never put in a notice and never returned to an owner.

export const FRONT_DESK_ROLLOUT_KEY = "front_desk";
export const SEAT_SOURCES = ["plan_included", "custom_agreed", "pilot"] as const;
export type SeatSource = (typeof SEAT_SOURCES)[number];
export const REASON_MAX = 500;

export const SEAT_LIMIT_MAX = 50;

/**
 * Turning Front Desk on or off for ONE studio (0420). `seatLimit` (1 to 50) replaces the studio's live grants with one grant of that size when it
 * differs; null keeps the grants as they are. Off unlists the studio and cancels its pending receptionist invitations; receptionist rows and grants
 * are kept. The database refuses to turn the key on while another studio is listed (status other_studios_listed), so turning one studio on never
 * switches on another.
 */
export const STUDIO_FRONT_DESK_STATUSES = ["enabled", "seat_limit_set", "disabled", "unchanged", "not_found", "other_studios_listed"] as const;
export type StudioFrontDeskStatus = (typeof STUDIO_FRONT_DESK_STATUSES)[number];
export type StudioFrontDeskAnswer = {
  status: StudioFrontDeskStatus; seatLimit: number; seatsActive: number; seatsReserved: number; invitationsRevoked: number; otherStudios: number;
};
export type StudioFrontDeskOutcome = ({ kind: "ok" } & StudioFrontDeskAnswer) | { kind: "refused" } | { kind: "unknown" };

const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/** The command's jsonb, or null for anything else: an unknown status or a missing or non-count number. */
export function parseStudioFrontDeskAnswer(data: unknown): StudioFrontDeskAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (!(STUDIO_FRONT_DESK_STATUSES as readonly unknown[]).includes(d.status)) return null;
  const seatLimit = count(d.seat_limit);
  const seatsActive = count(d.seats_active);
  const seatsReserved = count(d.seats_reserved);
  const invitationsRevoked = count(d.invitations_revoked);
  if (seatLimit === null || seatsActive === null || seatsReserved === null || invitationsRevoked === null) return null;
  const otherStudios = d.status === "other_studios_listed" ? count(d.other_studios) : 0;
  if (otherStudios === null || (d.status === "other_studios_listed" && otherStudios < 1)) return null;
  return { status: d.status as StudioFrontDeskStatus, seatLimit, seatsActive, seatsReserved, invitationsRevoked, otherStudios };
}

export async function setStudioFrontDesk(
  a: { studioId: string; on: boolean; seatLimit: number | null },
  actor: Actor,
  rpc: RolloutRpc = defaultRpc,
): Promise<StudioFrontDeskOutcome> {
  try {
    const { data, error } = await rpc("admin_set_studio_front_desk", {
      p_studio_id: a.studioId, p_on: a.on, p_seat_limit: a.seatLimit, p_actor_user_id: actor.userId, p_actor_email: actor.email,
    });
    if (error) return errorOutcome(error);
    const answer = parseStudioFrontDeskAnswer(data);
    return answer ? { kind: "ok", ...answer } : { kind: "unknown" };
  } catch {
    return { kind: "unknown" };
  }
}

// The sentences both admin screens use for the switch. REFUSED = the database rejected it and rolled back. UNKNOWN = the answer did not come back,
// and it may have committed: never "nothing changed".
export const REFUSED_NOTICE = "That was refused. Nothing changed.";
export const UNKNOWN_NOTICE = "The result is UNKNOWN: the change may or may not have been saved. Reload this page and check before trying again.";
export const NOT_FOUND_NOTICE = "That studio was not found.";
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** Turning a studio on while Front Desk is off for everyone would switch on the studios still on its list too, so the database refused. */
export const otherStudiosListedNotice = (n: number) =>
  `Nothing changed. Front Desk is off for every studio, but ${plural(n, "other studio is", "other studios are")} still on its list, and turning this studio on would turn ${n === 1 ? "it" : "them"} on too. First remove the studios that should stay off from the list in Admin > Front desk.`;
export const invitationsCancelledNotice = (n: number) => `${plural(n, "pending receptionist invitation was", "pending receptionist invitations were")} cancelled.`;
export const switchedOffNotice = (invitationsRevoked: number) =>
  invitationsRevoked > 0 ? `Front desk switched off for this studio. ${invitationsCancelledNotice(invitationsRevoked)}` : "Front desk switched off for this studio.";

/**
 * Grant answers with the grant's id (a uuid string). `operationKey` is the one key the admin page made for the form it rendered (0405): the database makes a
 * grant made twice with the same key one grant, so a double submit, a retry or a second tab holding the same form cannot grant twice.
 */
export const grantFrontDeskSeats = (
  a: { studioId: string; seats: number; source: SeatSource; reason: string; expiresAt: string | null; operationKey: string },
  actor: Actor,
  rpc: RolloutRpc = defaultRpc,
) =>
  call(rpc, "admin_grant_front_desk_seats", {
    p_studio_id: a.studioId, p_seats: a.seats, p_source: a.source, p_reason: a.reason, p_expires_at: a.expiresAt,
    p_actor_user_id: actor.userId, p_actor_email: actor.email, p_operation_key: a.operationKey,
  });

/** Revoke answers with jsonb, not a string, so it reads its own result. Same three outcomes as the other commands. */
export async function revokeFrontDeskSeats(
  a: { seatId: string; reason: string },
  actor: Actor,
  rpc: RolloutRpc = defaultRpc,
): Promise<{ kind: "ok"; status: string; seatsOverLimit: number } | { kind: "refused" } | { kind: "unknown" }> {
  try {
    const { data, error } = await rpc("admin_revoke_front_desk_seats", {
      p_seat_id: a.seatId, p_reason: a.reason, p_actor_user_id: actor.userId, p_actor_email: actor.email,
    });
    if (error) return errorOutcome(error);
    const d = data as { status?: unknown; seats_over_limit?: unknown } | null;
    if (!d || typeof d.status !== "string") return { kind: "unknown" };
    return { kind: "ok", status: d.status, seatsOverLimit: typeof d.seats_over_limit === "number" ? d.seats_over_limit : 0 };
  } catch {
    return { kind: "unknown" };
  }
}

export type FrontDeskListing = {
  switchOn: boolean; seatLimit: number; seatsActive: number; seatsReserved: number; seatsOverLimit: number;
  seats: { id: string; seats: number; source: string; reason: string; grantedAt: string; expiresAt: string | null; state: "live" | "expired" | "revoked" }[];
};

export function parseFrontDeskListing(data: unknown): FrontDeskListing | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" ? v : null);
  if (typeof d.switch_on !== "boolean" || n(d.seat_limit) === null || n(d.seats_active) === null || n(d.seats_reserved) === null || n(d.seats_over_limit) === null || !Array.isArray(d.seats)) return null;
  const seats: FrontDeskListing["seats"] = [];
  for (const g of d.seats as Record<string, unknown>[]) {
    if (typeof g.id !== "string" || typeof g.seats !== "number" || typeof g.source !== "string" || typeof g.granted_at !== "string") return null;
    if (g.state !== "live" && g.state !== "expired" && g.state !== "revoked") return null;
    seats.push({ id: g.id, seats: g.seats, source: g.source, reason: typeof g.reason === "string" ? g.reason : "", grantedAt: g.granted_at, expiresAt: typeof g.expires_at === "string" ? g.expires_at : null, state: g.state });
  }
  return { switchOn: d.switch_on, seatLimit: d.seat_limit as number, seatsActive: d.seats_active as number, seatsReserved: d.seats_reserved as number, seatsOverLimit: d.seats_over_limit as number, seats };
}

/**
 * The admin page shows the outcome of the last action from its own `notice` query parameter. That parameter is user-editable, so only the
 * fixed sentences the actions can produce (and the one counted sentence) are rendered; anything else becomes a generic line. A crafted
 * link therefore cannot put free text on the page.
 */
const FIXED_NOTICES: readonly string[] = [
  "Not authorized.",
  "Choose a studio from the list.",
  "Choose on or off.",
  REFUSED_NOTICE,
  UNKNOWN_NOTICE,
  NOT_FOUND_NOTICE,
  "Already on.",
  "Front desk switched on for this studio.",
  "It was not on.",
  "Front desk switched off for this studio.",
  "Seats must be a whole number from 1 to 50.",
  "Choose where the seats come from.",
  `A reason of 1 to ${REASON_MAX} characters is required.`,
  "Enter the expiry as a date.",
  "The expiry must be in the future.",
  "Seats granted.",
  "Reload the page and try again.",
  "Choose a grant from the list.",
  "That grant was not found.",
  "Already revoked.",
  "Revoked.",
];
const OVER_LIMIT_NOTICE = /^Revoked\. [1-9]\d{0,2} receptionists? (is|are) now over the seat limit and cannot use the front desk\. Nothing was deleted\.$/;
// A counted sentence is shown only when rebuilding it from the count it carries gives back exactly the same text.
const COUNTED_NOTICES: readonly ((n: number) => string)[] = [otherStudiosListedNotice, switchedOffNotice];

export function safeNotice(notice: unknown, ok: boolean): string | null {
  if (typeof notice !== "string" || notice === "") return null;
  if (FIXED_NOTICES.includes(notice) || OVER_LIMIT_NOTICE.test(notice)) return notice;
  const n = Number(/\b([1-9]\d{0,2})\b/.exec(notice)?.[1]);
  if (Number.isInteger(n) && COUNTED_NOTICES.some((build) => build(n) === notice)) return notice;
  return ok ? "Done." : "That did not go through.";
}
