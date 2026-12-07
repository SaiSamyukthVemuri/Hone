/**
 * GOLDEN SPEC: a team member is invited, signs in, accepts, and lands in their studio.
 *
 * Models (supabase/migrations, app/(app)/settings/team/actions.ts):
 *   0007 pending_invitations_status_check ......... the status domain
 *   0007 pending_invitations_email_pending_unique . at most one PENDING invitation per lower(email), across ALL studios
 *   0001 / 0216 unique (studio_id, user_id) ....... one practitioners row and one studio_receptionists row per studio and user
 *   0216 *_membership_guard triggers .............. never an active practitioner AND an active receptionist in one studio (raises)
 *   0141 reconcile_my_pending_invitation .......... sign-in reconciliation: links ONLY by copying current-version consent
 *   0141 admin_accept_pending_invitation .......... the explicit acceptance command: stamps fresh consent, reactivates in place
 *   0218 link_invited_membership .................. the shared linker (practitioner or receptionist branch)
 *   team actions invitePractitionerAction ......... refuses an address already active as a practitioner in the studio
 *   team actions revokeInvitationAction ........... pending -> revoked, filtered on status = 'pending'
 *
 * One invitee (verified Auth email "a") acts. Invitations may name "a" or another address "b", so a model that ignores
 * the email is caught. "other" is a second Auth user who holds an active practitioner row in studio 0 under the stored
 * email "a" (an address that has since moved): the seed that reaches the 'conflict' branch. Bounded to two studios and
 * three invitations. Every RPC branch is its own action so `fired` proves each branch is reachable.
 */
import type { Action, Machine } from "../machine";

export const STATUSES = ["pending", "accepted", "revoked"] as const;
export type Status = (typeof STATUSES)[number];
/** Every `'status', '<x>'` the three RPCs can return. */
export const OUTCOMES = ["no_invitation", "ambiguous", "already_linked", "acceptance_required", "conflict", "linked"] as const;
export type Outcome = (typeof OUTCOMES)[number] | "raised";
/**
 * 'ambiguous' (count of pending invitations for the email > 1) is unreachable while the 0007 partial unique index
 * holds; the conformance test pins the index and the reachable-outcome test pins that this branch is dead.
 */
export const UNREACHABLE_OUTCOMES = ["ambiguous"] as const;

type Studio = 0 | 1;
const STUDIOS: Studio[] = [0, 1];
type Email = "a" | "b";
const EMAILS: Email[] = ["a", "b"];
export const ME: Email = "a";
type Role = "practitioner" | "receptionist";
const ROLES: Role[] = ["practitioner", "receptionist"];
type Consent = "current" | "stale" | "none";
const MAX_INVITES = 3;

export interface Invite {
  studio: Studio;
  email: Email;
  role: Role;
  status: Status;
  /** history: the first status this invitation left 'pending' for (set by setStatus only) */
  final: Exclude<Status, "pending"> | null;
  /** history, set at acceptance: the acceptor's verified email and how many active memberships it then held in the studio */
  acceptedEmail: Email | null;
  activeAtAccept: number | null;
}
export interface Row {
  studio: Studio;
  kind: Role;
  active: boolean;
  consent: Consent;
}
export interface World {
  invites: Invite[];
  /** the invitee's practitioners / studio_receptionists rows */
  rows: Row[];
  /** studio where "other" holds an active practitioner row stored under email "a", or null */
  other: Studio | null;
}

export const setStatus = (inv: Invite, status: Status): Invite => ({ ...inv, status, final: inv.final ?? (status === "pending" ? null : status) });
const setInvite = (w: World, i: number, inv: Invite): World => ({ ...w, invites: w.invites.map((x, j) => (j === i ? inv : x)) });
const activeIn = (w: World, studio: Studio, kind?: Role) => w.rows.filter((r) => r.studio === studio && r.active && (kind === undefined || r.kind === kind));
const rowIndex = (w: World, studio: Studio, kind: Role) => w.rows.findIndex((r) => r.studio === studio && r.kind === kind);
export const pendingFor = (w: World, email: Email) => w.invites.flatMap((inv, i) => (inv.status === "pending" && inv.email === email ? [i] : []));
/** reconcile's evidence query: any practitioners row of the caller with current terms + privacy (active or not, any studio). */
const hasEvidence = (w: World) => w.rows.some((r) => r.kind === "practitioner" && r.consent === "current");

export interface Step {
  outcome: Outcome;
  world: World | null;
}

/**
 * link_invited_membership (0218). Writes the row in place when one exists (unique per studio and user), inserts
 * otherwise, then accepts the invitation. The 0216 kind guard RAISES when the other kind is active in the studio:
 * the whole transaction rolls back and the invitation stays pending.
 */
export function link(w: World, i: number, consent: Consent, opts: { inPlace?: boolean; kindGuard?: boolean } = {}): Step {
  const { inPlace = true, kindGuard = true } = opts;
  const inv = w.invites[i];
  const other: Role = inv.role === "receptionist" ? "practitioner" : "receptionist";
  // The receptionist branch's own 'conflict' pre-check (another user's active desk row under this email) is not
  // modelled: "other" holds a practitioner row only. The callers' practitioner conflict check is.
  if (kindGuard && activeIn(w, inv.studio, other).length > 0) return { outcome: "raised", world: null };
  const at = inPlace ? rowIndex(w, inv.studio, inv.role) : -1;
  const row: Row = { studio: inv.studio, kind: inv.role, active: true, consent };
  const rows = at >= 0 ? w.rows.map((r, j) => (j === at ? row : r)) : [...w.rows, row];
  const linked = { ...w, rows };
  const accepted = { ...setStatus(inv, "accepted"), acceptedEmail: ME, activeAtAccept: activeIn(linked, inv.studio).length };
  return { outcome: "linked", world: setInvite(linked, i, accepted) };
}

/** Accept without touching rows: the 'already_linked' branch of both RPCs. */
const acceptAsIs = (w: World, i: number): World =>
  setInvite(w, i, { ...setStatus(w.invites[i], "accepted"), acceptedEmail: ME, activeAtAccept: activeIn(w, w.invites[i].studio).length });

/** Shared head of both RPCs: count pending invitations for the caller's verified email. */
function head(w: World): Step | number {
  const pending = pendingFor(w, ME);
  if (pending.length === 0) return { outcome: "no_invitation", world: null };
  if (pending.length > 1) return { outcome: "ambiguous", world: null };
  return pending[0];
}
const conflictIn = (w: World, studio: Studio) => w.other === studio;

/** reconcile_my_pending_invitation (0141), called at every sign-in. */
export function reconcile(w: World): Step {
  const h = head(w);
  if (typeof h !== "number") return h;
  const inv = w.invites[h];
  const same = w.rows.find((r) => r.studio === inv.studio && r.kind === "practitioner");
  if (same) return same.active ? { outcome: "already_linked", world: acceptAsIs(w, h) } : { outcome: "acceptance_required", world: null };
  if (conflictIn(w, inv.studio)) return { outcome: "conflict", world: null };
  if (!hasEvidence(w)) return { outcome: "acceptance_required", world: null };
  return link(w, h, "current");
}

/** admin_accept_pending_invitation (0141), the explicit acceptance from /accept-invitation. */
export function adminAccept(w: World): Step {
  const h = head(w);
  if (typeof h !== "number") return h;
  const inv = w.invites[h];
  const same = w.rows.find((r) => r.studio === inv.studio && r.kind === "practitioner");
  if (same?.active) return { outcome: "already_linked", world: acceptAsIs(w, h) };
  if (conflictIn(w, inv.studio)) return { outcome: "conflict", world: null };
  return link(w, h, "current");
}

/** One action per (command, outcome). A no-change outcome is a self-loop so `fired` still records it. */
const branch = (name: string, cmd: (w: World) => Step, outcome: Outcome): Action<World> => ({
  name: `${name}:${outcome}`,
  next: (w) => {
    const r = cmd(w);
    return r.outcome === outcome ? [r.world ?? w] : [];
  },
});

const fresh = (studio: Studio, email: Email, role: Role): Invite => ({ studio, email, role, status: "pending", final: null, acceptedEmail: null, activeAtAccept: null });

/** invitePractitionerAction + the DB insert: owner-only, refuses an active practitioner address, global pending index. */
export function invite(w: World, studio: Studio, email: Email, role: Role, opts: { pendingIndex?: boolean } = {}): World | null {
  const { pendingIndex = true } = opts;
  if (w.invites.length >= MAX_INVITES) return null;
  if (pendingIndex && pendingFor(w, email).length > 0) return null;
  const activePractitioner = email === ME ? activeIn(w, studio, "practitioner").length > 0 || w.other === studio : false;
  if (activePractitioner) return null;
  if (role === "receptionist" && email === ME && activeIn(w, studio, "receptionist").length > 0) return null;
  return { ...w, invites: [...w.invites, fresh(studio, email, role)] };
}

const seeds: { rows: Row[]; other: Studio | null; invites: Invite[] }[] = [
  { rows: [], other: null, invites: [] },
  { rows: [{ studio: 0, kind: "practitioner", active: true, consent: "current" }], other: null, invites: [] },
  { rows: [{ studio: 1, kind: "practitioner", active: false, consent: "stale" }], other: null, invites: [] },
  // The invitee is already active in studio 0 under a stored address that has since changed, so the team action's
  // email pre-check missed it: the 'already_linked' branch. The invitation asks for the receptionist role.
  { rows: [{ studio: 0, kind: "practitioner", active: true, consent: "current" }], other: null, invites: [fresh(0, "a", "receptionist")] },
  // "other" already holds studio 0 under the stored address "a" when the invitation was raised (admin new-studio flow
  // inserts it with the service role, or the address moved after the invite): the team action's pre-check cannot see it.
  { rows: [{ studio: 1, kind: "practitioner", active: true, consent: "current" }], other: 0, invites: [fresh(0, "a", "practitioner")] },
];

export const authModel: Machine<World> = {
  name: "auth",
  init: seeds,
  actions: [
    { name: "invite", next: (w) => STUDIOS.flatMap((s) => EMAILS.flatMap((e) => ROLES.flatMap((r) => invite(w, s, e, r) ?? []))) },
    { name: "revoke", next: (w) => w.invites.flatMap((inv, i) => (inv.status === "pending" ? [setInvite(w, i, setStatus(inv, "revoked"))] : [])) },
    {
      name: "deactivateMembership",
      next: (w) => w.rows.flatMap((r, j) => (r.active ? [{ ...w, rows: w.rows.map((x, k) => (k === j ? { ...x, active: false } : x)) }] : [])),
    },
    branch("reconcile", reconcile, "no_invitation"),
    branch("reconcile", reconcile, "already_linked"),
    branch("reconcile", reconcile, "acceptance_required"),
    branch("reconcile", reconcile, "conflict"),
    branch("reconcile", reconcile, "linked"),
    branch("reconcile", reconcile, "raised"),
    branch("adminAccept", adminAccept, "no_invitation"),
    branch("adminAccept", adminAccept, "already_linked"),
    branch("adminAccept", adminAccept, "conflict"),
    branch("adminAccept", adminAccept, "linked"),
    branch("adminAccept", adminAccept, "raised"),
  ],
  invariants: [
    { name: "StatusInDomain", holds: (w) => w.invites.every((i) => (STATUSES as readonly string[]).includes(i.status)) },
    { name: "AtMostOnePendingPerEmail", holds: (w) => EMAILS.every((e) => pendingFor(w, e).length <= 1) },
    { name: "RevokedOrAcceptedIsFinal", holds: (w) => w.invites.every((i) => (i.final === null ? i.status === "pending" : i.status === i.final)) },
    { name: "AcceptedMatchesEmail", holds: (w) => w.invites.every((i) => i.status !== "accepted" || i.acceptedEmail === i.email) },
    { name: "OneRowPerStudioAndKind", holds: (w) => w.rows.every((r, j) => w.rows.findIndex((x) => x.studio === r.studio && x.kind === r.kind) === j) },
    { name: "NoDualActiveKind", holds: (w) => STUDIOS.every((s) => !(activeIn(w, s, "practitioner").length > 0 && activeIn(w, s, "receptionist").length > 0)) },
    { name: "AcceptedHasExactlyOneMembership", holds: (w) => w.invites.every((i) => i.status !== "accepted" || i.activeAtAccept === 1) },
    { name: "ActiveMembershipHasCurrentConsent", holds: (w) => w.rows.every((r) => !r.active || r.consent === "current") },
  ],
};

export const statusesOf = (w: World): string[] => w.invites.map((i) => i.status);

/**
 * The post-sign-in routing rule resolvePostSignInDestination applies to each reconcile outcome (desk flag OFF, no
 * explicit next). Every destination is a same-origin path; sameOriginDestination enforces that for any caller input.
 */
export function destinationFor(outcome: string, chooseStudio: boolean, next = "/dashboard"): { dest: string; clearSelection: boolean } {
  if (outcome === "acceptance_required") return { dest: "/accept-invitation", clearSelection: false };
  if (outcome === "conflict") return { dest: "/no-access?reason=invite-conflict", clearSelection: false };
  if (outcome === "ambiguous") return { dest: "/no-access?reason=invite-ambiguous", clearSelection: false };
  if ((outcome === "linked" || outcome === "already_linked") && chooseStudio) return { dest: "/dashboard", clearSelection: true };
  return { dest: next, clearSelection: false };
}
// control: re-recorded with the break
