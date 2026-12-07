/**
 * GOLDEN SPEC: a new client joins the waitlist, is invited, and books from the invitation.
 *
 * Models (supabase/migrations):
 *   0188 new_client_waitlist_entries_status_check ........... the entry status domain
 *   0325 new_client_waitlist_entries_transition_guard ....... the entry edge relation (the model's edges must EQUAL it)
 *   0192 new_client_waitlist_invitations_one_live_per_entry . at most one invitation with no outcome per entry
 *   0192 ..._one_terminal_outcome_check ..................... redeemed | expired | released | declined, at most one
 *   0192 issue_scoped_new_client_waitlist_invitation ........ open round with room, claimed entry, no live invitation -> invited
 *   0192 redeem_new_client_waitlist_invitation_verified ..... live, unexpired, proof capability matches -> redeemed
 *                                                              (it does NOT read the entry: LiveInvitationImpliesInvited is what makes that safe)
 *   0313 redeem_and_book_waitlist_invitation ................ redeem + create_public_appointment_for_new_client + booking link,
 *                                                              all or nothing (a refusal raises WA313 and rolls the redeem back)
 *   0195 create_waitlist_public_appointment ................. the legacy book-after-redeem command; both convert through
 *   0192 record_new_client_waitlist_conversion .............. invited + a redeemed invitation -> converted
 *   0364 replace_waitlist_invitation ........................ latest invitation live and unexpired, no open follow-up ->
 *                                                              release + requeue + claim + issue in one transaction
 *   0325 decline_waitlist_invitation_with_answers ........... declined; entry invited -> released -> waiting; opens a follow-up
 *   0325 link_waitlist_followup_appointment ................. waiting -> converted for an open follow-up (manual link)
 *   0192 expire / release, 0200 requeue, 0201 close_unbooked, 0189 claim / remove
 *
 * Entry statuses come only from the CHECK. There is no 'declined' ENTRY status: a decline is an INVITATION outcome, and
 * the entry goes back to 'waiting' (tests/formal/waitlist-invitation-locks.model.ts writes an illegal entry 'declined').
 *
 * Rounds: the open admission round's allowance counts invitations that are redeemed or live and unexpired
 * (waitlist_admission_round_consumed). replace_waitlist_invitation closes a full round and opens one with allowance 100
 * rather than refuse; the model includes that branch.
 *
 * Bounded to two entries, two invitations and two rounds of allowance 1 (a full round is reachable). The replace
 * branch that opens an allowance-100 round needs a third invitation, so the test drives replace() on a seeded world.
 */
import type { Machine } from "../machine";

export const STATUSES = ["waiting", "claimed", "invited", "converted", "expired", "released", "removed"] as const;
export type Status = (typeof STATUSES)[number];
/** An invitation's outcome: no outcome yet ("live"), or exactly one of the four *_at columns. */
export const OUTCOMES = ["live", "redeemed", "expired", "released", "declined"] as const;
export type Outcome = (typeof OUTCOMES)[number];

const ENTRIES = 2;
const MAX_INVITATIONS = 2;
const MAX_ROUNDS = 2;
const ALLOWANCE = 1;
export const REPLACE_ROUND_ALLOWANCE = 100;

export interface Invitation {
  entry: number;
  round: number;
  outcome: Outcome;
  /** expires_at has passed (the row may still have no outcome) */
  lapsed: boolean;
  /** times this invitation was redeemed */
  redemptions: number;
  /** a waitlist_invitation_bookings row links it to an appointment */
  booked: boolean;
  /** replace_waitlist_invitation superseded it */
  replaced: boolean;
}
export interface Entry {
  status: Status;
  /** an open waitlist_followups row (from a decline) */
  followupOpen: boolean;
  /** converted by the manual follow-up link */
  manualLinked: boolean;
  /** appointments booked for this entry */
  bookings: number;
  everConverted: boolean;
}
export interface Round {
  allowance: number;
  open: boolean;
}
export interface World {
  entries: Entry[];
  invs: Invitation[];
  rounds: Round[];
}

const setEntry = (w: World, e: number, patch: Partial<Entry>): World => ({
  ...w,
  entries: w.entries.map((x, j) => {
    if (j !== e) return x;
    const n = { ...x, ...patch };
    if (n.status === "converted") n.everConverted = true;
    return n;
  }),
});
const setInv = (w: World, i: number, patch: Partial<Invitation>): World => ({ ...w, invs: w.invs.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
const eachEntry = (w: World, f: (x: Entry, e: number) => World | null): World[] => w.entries.flatMap((x, e) => f(x, e) ?? []);
const eachInv = (w: World, f: (x: Invitation, i: number) => World | null): World[] => w.invs.flatMap((x, i) => f(x, i) ?? []);

const liveOf = (w: World, e: number) => w.invs.findIndex((i) => i.entry === e && i.outcome === "live");
const hasRedeemed = (w: World, e: number) => w.invs.some((i) => i.entry === e && i.outcome === "redeemed");
const latestOf = (w: World, e: number) => w.invs.map((x, i) => [x, i] as const).filter(([x]) => x.entry === e).pop()?.[1] ?? -1;
const openRound = (w: World) => w.rounds.findIndex((r) => r.open);
export const consumed = (w: World, r: number) => w.invs.filter((i) => i.round === r && (i.outcome === "redeemed" || (i.outcome === "live" && !i.lapsed))).length;
/** an invitation the recipient can still act on */
const actionable = (x: Invitation) => x.outcome === "live" && !x.lapsed;

/** issue_scoped_new_client_waitlist_invitation. null = refused. */
export function issue(w: World, e: number): World | null {
  const r = openRound(w);
  if (r < 0) return null; // no_round_open
  if (consumed(w, r) >= w.rounds[r].allowance) return null; // round_full
  if (w.entries[e].status !== "claimed") return null; // not_claimed
  if (liveOf(w, e) >= 0) return null; // already_invited (live = no outcome, expired or not)
  const inv: Invitation = { entry: e, round: r, outcome: "live", lapsed: false, redemptions: 0, booked: false, replaced: false };
  return setEntry({ ...w, invs: [...w.invs, inv] }, e, { status: "invited" });
}

/** redeem_new_client_waitlist_invitation_verified. null = refused. */
export function redeem(w: World, i: number): World | null {
  const x = w.invs[i];
  if (!actionable(x)) return null; // not_live
  // proof_required / proof_expired / proof_invalid: the recipient's proof capability is a precondition the model
  // grants (the conformance test pins the check); it adds no state the invariants depend on.
  return setInv(w, i, { outcome: "redeemed", redemptions: x.redemptions + 1 });
}

/** record_new_client_waitlist_conversion via create_waitlist_public_appointment. null = refused. */
export function bookAndConvert(w: World, e: number): World | null {
  if (w.entries[e].status !== "invited") return null; // not_invited
  if (!hasRedeemed(w, e)) return null; // not_redeemed
  return setEntry(w, e, { status: "converted", bookings: w.entries[e].bookings + 1 });
}

/** release_new_client_waitlist_entry. null = refused. */
export function release(w: World, e: number): World | null {
  if (!["claimed", "invited", "expired"].includes(w.entries[e].status)) return null; // not_releasable
  if (hasRedeemed(w, e)) return null; // already_redeemed
  const l = liveOf(w, e);
  const w1 = l >= 0 ? setInv(w, l, { outcome: "released" }) : w;
  return setEntry(w1, e, { status: "released" });
}

/** requeue_new_client_waitlist_entry. null = refused. */
export function requeue(w: World, e: number): World | null {
  if (!["released", "expired"].includes(w.entries[e].status)) return null;
  if (hasRedeemed(w, e)) return null; // already_redeemed
  return setEntry(w, e, { status: "waiting" });
}

/** claim_new_client_waitlist_entry. null = refused. */
export const claim = (w: World, e: number): World | null => (w.entries[e].status === "waiting" ? setEntry(w, e, { status: "claimed" }) : null);

/** replace_waitlist_invitation: every step or none. null = refused. */
export function replace(w: World, e: number): World | null {
  if (w.entries[e].status !== "invited") return null; // no_live_invitation
  const old = latestOf(w, e);
  if (old < 0) return null;
  const x = w.invs[old];
  if (x.outcome === "redeemed") return null; // invitation_redeemed
  if (x.outcome !== "live") return null; // invitation_ended
  if (x.lapsed) return null; // invitation_expired
  if (w.entries[e].followupOpen) return null; // pending_owner_review
  let n = release(w, e);
  n = n && requeue(n, e);
  n = n && claim(n, e);
  if (!n) return null;
  const r = openRound(n);
  if (r >= 0 && consumed(n, r) >= n.rounds[r].allowance) {
    n = { ...n, rounds: [...n.rounds.map((y, j) => (j === r ? { ...y, open: false } : y)), { allowance: REPLACE_ROUND_ALLOWANCE, open: true }] };
  }
  n = issue(n, e);
  return n && setInv(n, old, { replaced: true });
}

export function makeWaitlistModel(ops: { redeemAndBook?: (w: World, i: number) => World | null } = {}): Machine<World> {
  /** redeem_and_book_waitlist_invitation: redeem, then book; any refusal rolls the redeem back. */
  const redeemAndBook =
    ops.redeemAndBook ??
    ((w: World, i: number) => {
      const r = redeem(w, i);
      const b = r && bookAndConvert(r, w.invs[i].entry);
      return b && setInv(b, i, { booked: true });
    });
  return {
    name: "waitlist",
    init: [{ entries: Array.from({ length: ENTRIES }, () => ({ status: "waiting" as Status, followupOpen: false, manualLinked: false, bookings: 0, everConverted: false })), invs: [], rounds: [{ allowance: ALLOWANCE, open: true }] }],
    actions: [
      { name: "claim", next: (w) => eachEntry(w, (_, e) => claim(w, e)) },
      { name: "issue", next: (w) => (w.invs.length < MAX_INVITATIONS ? eachEntry(w, (_, e) => issue(w, e)) : []) },
      { name: "lapse", next: (w) => eachInv(w, (x, i) => (x.outcome === "live" && !x.lapsed ? setInv(w, i, { lapsed: true }) : null)) },
      { name: "redeem", next: (w) => eachInv(w, (_, i) => redeem(w, i)) },
      { name: "redeemAndBook", next: (w) => eachInv(w, (_, i) => redeemAndBook(w, i)) },
      { name: "bookAfterRedeem", next: (w) => eachEntry(w, (_, e) => bookAndConvert(w, e)) },
      {
        name: "expire",
        next: (w) =>
          eachEntry(w, (x, e) => {
            const l = liveOf(w, e);
            if (l < 0 || !w.invs[l].lapsed || hasRedeemed(w, e) || x.status !== "invited") return null;
            return setEntry(setInv(w, l, { outcome: "expired" }), e, { status: "expired" });
          }),
      },
      { name: "release", next: (w) => eachEntry(w, (_, e) => release(w, e)) },
      { name: "requeue", next: (w) => eachEntry(w, (_, e) => requeue(w, e)) },
      { name: "remove", next: (w) => eachEntry(w, (x, e) => (["waiting", "released", "expired"].includes(x.status) ? setEntry(w, e, { status: "removed" }) : null)) },
      {
        name: "decline",
        next: (w) =>
          eachInv(w, (x, i) =>
            actionable(x) && w.entries[x.entry].status === "invited" ? setEntry(setInv(w, i, { outcome: "declined" }), x.entry, { status: "waiting", followupOpen: true }) : null,
          ),
      },
      { name: "replace", next: (w) => (w.invs.length < MAX_INVITATIONS ? eachEntry(w, (_, e) => replace(w, e)).filter((n) => n.rounds.length <= MAX_ROUNDS) : []) },
      {
        name: "closeUnbooked",
        next: (w) =>
          eachEntry(w, (x, e) => {
            // the redeemed invitation gets closed_at; once released the entry can never be requeued (it holds a redemption)
            return x.status === "invited" && hasRedeemed(w, e) ? setEntry(w, e, { status: "released" }) : null;
          }),
      },
      {
        name: "manualLink",
        next: (w) =>
          eachEntry(w, (x, e) => (x.status === "waiting" && x.followupOpen ? setEntry(w, e, { status: "converted", followupOpen: false, manualLinked: true, bookings: x.bookings + 1 }) : null)),
      },
      { name: "closeRound", next: (w) => (openRound(w) >= 0 ? [{ ...w, rounds: w.rounds.map((r) => ({ ...r, open: false })) }] : []) },
      { name: "openRound", next: (w) => (openRound(w) < 0 && w.rounds.length < MAX_ROUNDS ? [{ ...w, rounds: [...w.rounds, { allowance: ALLOWANCE, open: true }] }] : []) },
    ],
    invariants: [
      { name: "StatusInDomain", holds: (w) => w.entries.every((x) => (STATUSES as readonly string[]).includes(x.status)) },
      { name: "OneLiveInvitationPerEntry", holds: (w) => w.entries.every((_, e) => w.invs.filter((i) => i.entry === e && i.outcome === "live").length <= 1) },
      { name: "LiveInvitationImpliesInvited", holds: (w) => w.invs.every((i) => i.outcome !== "live" || w.entries[i.entry].status === "invited") },
      { name: "ReplacedInvitationIsDead", holds: (w) => w.invs.every((i) => !i.replaced || i.outcome === "released") },
      { name: "NoRedeemOrDeclineAfterExpiry", holds: (w) => w.invs.every((i) => !i.lapsed || (i.outcome !== "redeemed" && i.outcome !== "declined")) },
      { name: "RedeemedAtMostOnce", holds: (w) => w.invs.every((i) => i.redemptions === (i.outcome === "redeemed" ? 1 : 0)) },
      { name: "OneBookingPerEntry", holds: (w) => w.entries.every((x) => x.bookings <= 1) },
      { name: "BookingOnlyFromRedeemedInvitation", holds: (w) => w.invs.every((i) => !i.booked || i.outcome === "redeemed") },
      { name: "ConvertedIsTerminal", holds: (w) => w.entries.every((x) => !x.everConverted || x.status === "converted") },
      { name: "ConvertedHasRedemptionOrManualLink", holds: (w) => w.entries.every((x, e) => x.status !== "converted" || hasRedeemed(w, e) || x.manualLinked) },
      { name: "RedeemedEntryNeverRequeued", holds: (w) => w.entries.every((x, e) => !hasRedeemed(w, e) || ["invited", "converted", "released", "removed"].includes(x.status)) },
      { name: "RoundAllowanceRespected", holds: (w) => w.rounds.every((r, j) => consumed(w, j) <= r.allowance) },
    ],
  };
}

export const waitlistModel = makeWaitlistModel();
export const statusesOf = (w: World): string[] => w.entries.map((x) => x.status);
