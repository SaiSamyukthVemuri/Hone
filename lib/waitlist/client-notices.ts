import "server-only";

import { isMissingColumnError } from "@/lib/db/missing-column";
import { emailWaitlistReference } from "@/lib/email/waitlist-reference";
import { studioClientContactEmail, studioEmailIdentity, type StudioEmailIdentity } from "@/lib/email/studio-identity";
import {
  buildWaitlistInvitationReminderEmail,
  buildWaitlistWithdrawnEmail,
} from "@/lib/email/templates/waitlist-client-notices";
import { invitationExpiryLabel } from "@/lib/waitlist/invitation-deadline";
import { resolveStudioSetting } from "@/lib/studio/settings";

export const WAITLIST_REMINDER_TEMPLATE_KEY = "waitlist_invitation_reminder";
export const WAITLIST_WITHDRAWN_TEMPLATE_KEY = "waitlist_invitation_withdrawn";

export const REMINDER_WINDOW_MS = 24 * 60 * 60 * 1000;
export const REMINDER_MIN_LEFT_MS = 60 * 60 * 1000;
export const REMINDER_MIN_AGE_MS = 6 * 60 * 60 * 1000;
// Constraint: a release then a removal of one person within this window sends one notice, not two.
export const WITHDRAWN_SUPPRESS_SECONDS = 30 * 24 * 60 * 60;

// Constraint: ships off; owners can save their choice, but only an explicit "true" here sends anything.
export function waitlistClientEmailsActivated(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.HONE_WAITLIST_CLIENT_EMAILS_ENABLED === "true";
}

export type WaitlistNoticeOutcome =
  | "disabled"
  | "studio_switch_off"
  | "read_failed"
  | "stale"
  | "not_due"
  | "superseded"
  | "booked"
  | "client_requested"
  | "no_recipient"
  | "duplicate"
  | "suppressed"
  | "claim_failed"
  | "sent"
  | "send_failed";

type Row = Record<string, unknown>;
type Result<T> = { data: T; error: unknown };
type Query = {
  select: (c: string) => Query;
  eq: (c: string, v: unknown) => Query;
  maybeSingle: () => PromiseLike<Result<Row | null>>;
  then: PromiseLike<Result<Row[] | null>>["then"];
};
export type WaitlistNoticeAdmin = {
  from: (table: string) => Query;
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type WaitlistNoticeSend = (opts: {
  studioId: string;
  eventScope: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  studioIdentity?: StudioEmailIdentity;
}) => Promise<{ ok: boolean }>;

export type WaitlistNoticeDeps = {
  admin: WaitlistNoticeAdmin;
  send: WaitlistNoticeSend;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
};

type SwitchKey = "send_waitlist_invitation_reminder_email" | "send_waitlist_withdrawn_email";
const STUDIO_COLUMNS = "id, name, timezone, owner_email, postcare_contact_email";

class ReadFailed extends Error {}

async function readStudioWithSwitch(admin: WaitlistNoticeAdmin, studioId: string, key: SwitchKey): Promise<Row | "off"> {
  const { data, error } = await admin.from("studios").select(`${STUDIO_COLUMNS}, ${key}`).eq("id", studioId).maybeSingle();
  // Constraint: 0522 may not be applied yet; a missing switch column is "off", never an error.
  if (error && isMissingColumnError(error as { code?: string; message?: string }, key)) return "off";
  if (error || !data) throw new ReadFailed("studios");
  return resolveStudioSetting(data as never, key) ? data : "off";
}

async function readOne(admin: WaitlistNoticeAdmin, table: string, columns: string, filters: Array<[string, unknown]>): Promise<Row | null> {
  let q = admin.from(table).select(columns);
  for (const [c, v] of filters) q = q.eq(c, v);
  const { data, error } = await q.maybeSingle();
  if (error) throw new ReadFailed(table);
  return data;
}

async function readMany(admin: WaitlistNoticeAdmin, table: string, columns: string, filters: Array<[string, unknown]>): Promise<Row[]> {
  let q = admin.from(table).select(columns);
  for (const [c, v] of filters) q = q.eq(c, v);
  const { data, error } = await q;
  if (error || !Array.isArray(data)) throw new ReadFailed(table);
  return data;
}

const INVITATION_COLUMNS = "id, studio_id, entry_id, issued_at, expires_at, redeemed_at, expired_at, released_at, declined_at, closed_at";
const TERMINAL = ["redeemed_at", "expired_at", "released_at", "declined_at", "closed_at"] as const;

const ms = (v: unknown) => (typeof v === "string" ? Date.parse(v) : Number.NaN);

function dayLabel(iso: unknown, timezone: unknown): string | null {
  const t = ms(iso);
  if (!Number.isFinite(t)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: typeof timezone === "string" && timezone ? timezone : "UTC", weekday: "long", month: "long", day: "numeric",
    }).format(new Date(t));
  } catch {
    return null;
  }
}

async function hasWithdrawalRequest(admin: WaitlistNoticeAdmin, studioId: string, entryId: string): Promise<boolean> {
  const rows = await readMany(admin, "waitlist_followups", "id", [["studio_id", studioId], ["entry_id", entryId], ["kind", "withdrawal"]]);
  return rows.length > 0;
}

async function claimSendRecord(
  deps: WaitlistNoticeDeps,
  claim: { studioId: string; templateKey: string; dedupeKey: string; suppressKey: string | null; suppressSeconds: number | null },
  deliver: () => Promise<boolean>,
): Promise<WaitlistNoticeOutcome> {
  const { admin } = deps;
  const res = await admin.rpc("claim_client_email_send", {
    p_studio_id: claim.studioId,
    p_template_key: claim.templateKey,
    p_dedupe_key: claim.dedupeKey,
    p_suppress_key: claim.suppressKey,
    p_suppress_seconds: claim.suppressSeconds,
  });
  if (res.error) return "claim_failed";
  if (res.data === "duplicate" || res.data === "suppressed") return res.data;
  if (res.data !== "claimed") return "claim_failed";
  let sent = false;
  try {
    sent = await deliver();
  } catch {
    sent = false;
  }
  await admin.rpc("record_client_email_result", {
    p_studio_id: claim.studioId, p_template_key: claim.templateKey, p_dedupe_key: claim.dedupeKey, p_sent: sent,
  });
  return sent ? "sent" : "send_failed";
}

function invitationLiveAt(inv: Row, now: number): boolean {
  return TERMINAL.every((c) => inv[c] === null || inv[c] === undefined) && ms(inv.expires_at) > now;
}

export async function sendWaitlistInvitationReminder(
  args: { studioId: string; invitationId: string },
  deps: WaitlistNoticeDeps,
): Promise<WaitlistNoticeOutcome> {
  if (!waitlistClientEmailsActivated(deps.env)) return "disabled";
  const { admin } = deps;
  const now = (deps.now ?? (() => new Date()))().getTime();
  const { studioId, invitationId } = args;
  try {
    const studio = await readStudioWithSwitch(admin, studioId, "send_waitlist_invitation_reminder_email");
    if (studio === "off") return "studio_switch_off";
    const inv = await readOne(admin, "new_client_waitlist_invitations", INVITATION_COLUMNS, [["id", invitationId], ["studio_id", studioId]]);
    if (!inv) return "read_failed";
    if (inv.redeemed_at) return "booked";
    if (!invitationLiveAt(inv, now) || ms(inv.expires_at) - now < REMINDER_MIN_LEFT_MS) return "stale";
    if (ms(inv.expires_at) - now > REMINDER_WINDOW_MS || now - ms(inv.issued_at) < REMINDER_MIN_AGE_MS) return "not_due";
    const entryId = String(inv.entry_id);
    const siblings = await readMany(admin, "new_client_waitlist_invitations", "id, issued_at", [["entry_id", entryId], ["studio_id", studioId]]);
    if (siblings.some((s) => s.id !== inv.id && ms(s.issued_at) >= ms(inv.issued_at))) return "superseded";
    const entry = await readOne(admin, "new_client_waitlist_entries", "id, status, email", [["id", entryId], ["studio_id", studioId]]);
    if (!entry) return "read_failed";
    if (entry.status === "converted") return "booked";
    if (entry.status !== "invited") return "stale";
    if (await hasWithdrawalRequest(admin, studioId, entryId)) return "client_requested";
    const to = typeof entry.email === "string" ? entry.email.trim() : "";
    if (!to.includes("@")) return "no_recipient";

    const email = buildWaitlistInvitationReminderEmail({
      studioName: typeof studio.name === "string" ? studio.name : "",
      expiresAtLabel: invitationExpiryLabel(new Date(ms(inv.expires_at)), typeof studio.timezone === "string" ? studio.timezone : null),
      sentOnLabel: dayLabel(inv.issued_at, studio.timezone),
      studioContactEmail: studioClientContactEmail(studio as never),
      invitationReference: emailWaitlistReference(invitationId),
    });
    return await claimSendRecord(deps, {
      studioId, templateKey: WAITLIST_REMINDER_TEMPLATE_KEY, dedupeKey: `invitation:${invitationId}`, suppressKey: null, suppressSeconds: null,
    }, async () => {
      // Constraint: re-read after the claim; an invitation redeemed, declined or withdrawn meanwhile is never reminded.
      const again = await readOne(admin, "new_client_waitlist_invitations", INVITATION_COLUMNS, [["id", invitationId], ["studio_id", studioId]]);
      if (!again || !invitationLiveAt(again, now)) return false;
      const r = await deps.send({ studioId, eventScope: `${WAITLIST_REMINDER_TEMPLATE_KEY}/${invitationId}`, to, ...email, studioIdentity: studioEmailIdentity(studio as never) });
      return r.ok === true;
    });
  } catch (e) {
    if (e instanceof ReadFailed) return "read_failed";
    throw e;
  }
}

export async function sendWaitlistWithdrawnNotice(
  args: { studioId: string; entryId: string; action: "release" | "remove" },
  deps: WaitlistNoticeDeps,
): Promise<WaitlistNoticeOutcome> {
  if (!waitlistClientEmailsActivated(deps.env)) return "disabled";
  const { admin } = deps;
  const { studioId, entryId, action } = args;
  try {
    const studio = await readStudioWithSwitch(admin, studioId, "send_waitlist_withdrawn_email");
    if (studio === "off") return "studio_switch_off";
    const entry = await readOne(admin, "new_client_waitlist_entries", "id, status, email, released_at, removed_at", [["id", entryId], ["studio_id", studioId]]);
    if (!entry) return "read_failed";
    const expected = action === "release" ? "released" : "removed";
    if (entry.status === "converted") return "booked";
    if (entry.status !== expected) return "stale";
    const invitations = await readMany(admin, "new_client_waitlist_invitations", INVITATION_COLUMNS, [["entry_id", entryId], ["studio_id", studioId]]);
    if (invitations.some((i) => i.redeemed_at)) return "booked";
    if (await hasWithdrawalRequest(admin, studioId, entryId)) return "client_requested";
    const to = typeof entry.email === "string" ? entry.email.trim() : "";
    if (!to.includes("@")) return "no_recipient";

    const at = action === "release" ? entry.released_at : entry.removed_at;
    const withdrawn = action === "release"
      ? invitations.find((i) => typeof i.released_at === "string" && ms(i.released_at) === ms(at))
      : undefined;
    const email = buildWaitlistWithdrawnEmail({
      studioName: typeof studio.name === "string" ? studio.name : "",
      kind: withdrawn ? "invitation_withdrawn" : "removed_from_waitlist",
      studioContactEmail: studioClientContactEmail(studio as never),
      reference: withdrawn ? emailWaitlistReference(String(withdrawn.id)) : emailWaitlistReference(`entry:${entryId}`),
    });
    const stamp = Number.isFinite(ms(at)) ? ms(at) : "once";
    const dedupeKey = `entry:${entryId}:${action}:${stamp}`;
    return await claimSendRecord(deps, {
      studioId, templateKey: WAITLIST_WITHDRAWN_TEMPLATE_KEY, dedupeKey, suppressKey: `waitlist_entry:${entryId}`, suppressSeconds: WITHDRAWN_SUPPRESS_SECONDS,
    }, async () => {
      const r = await deps.send({ studioId, eventScope: `${WAITLIST_WITHDRAWN_TEMPLATE_KEY}/${dedupeKey}`, to, ...email, studioIdentity: studioEmailIdentity(studio as never) });
      return r.ok === true;
    });
  } catch (e) {
    if (e instanceof ReadFailed) return "read_failed";
    throw e;
  }
}

async function defaultDeps(): Promise<WaitlistNoticeDeps> {
  const [{ createAdminClient }, { sendWaitlistEmailIdempotent }] = await Promise.all([
    import("@/lib/supabase/admin-server"),
    import("@/lib/email/new-client-waitlist-send"),
  ]);
  return {
    admin: createAdminClient() as unknown as WaitlistNoticeAdmin,
    send: async (o) => {
      const out = await sendWaitlistEmailIdempotent({
        namespace: "client", studioId: o.studioId, eventScope: o.eventScope, eventOnlyKey: true,
        to: o.to, subject: o.subject, html: o.html, text: o.text, studioIdentity: o.studioIdentity,
      });
      return { ok: out.status === "accepted" };
    },
  };
}

export async function sendWaitlistWithdrawnNoticeSafely(args: { studioId: string; entryId: string; action: "release" | "remove" }): Promise<WaitlistNoticeOutcome | "error"> {
  if (!waitlistClientEmailsActivated()) return "disabled";
  try {
    return await sendWaitlistWithdrawnNotice(args, await defaultDeps());
  } catch {
    return "error";
  }
}

export const REMINDER_SWEEP_LIMIT = 200;

export async function runWaitlistInvitationReminderSweep(deps?: WaitlistNoticeDeps): Promise<{ activated: boolean; considered: number; outcomes: Record<string, number> }> {
  if (!waitlistClientEmailsActivated(deps?.env)) return { activated: false, considered: 0, outcomes: {} };
  const d = deps ?? (await defaultDeps());
  const now = (d.now ?? (() => new Date()))().getTime();
  type SweepQuery = {
    select: (c: string) => SweepQuery; is: (c: string, v: null) => SweepQuery; gt: (c: string, v: string) => SweepQuery;
    lte: (c: string, v: string) => SweepQuery; limit: (n: number) => PromiseLike<Result<Row[] | null>>;
  };
  let q = (d.admin.from("new_client_waitlist_invitations") as unknown as SweepQuery).select("id, studio_id");
  for (const c of TERMINAL) q = q.is(c, null);
  const { data, error } = await q
    .gt("expires_at", new Date(now + REMINDER_MIN_LEFT_MS).toISOString())
    .lte("expires_at", new Date(now + REMINDER_WINDOW_MS).toISOString())
    .limit(REMINDER_SWEEP_LIMIT);
  if (error || !Array.isArray(data)) throw new Error("waitlist_reminder_sweep_read_failed");
  const outcomes: Record<string, number> = {};
  for (const row of data) {
    if (typeof row.id !== "string" || typeof row.studio_id !== "string") continue;
    let o: WaitlistNoticeOutcome | "error";
    try {
      o = await sendWaitlistInvitationReminder({ studioId: row.studio_id, invitationId: row.id }, d);
    } catch {
      o = "error";
    }
    outcomes[o] = (outcomes[o] ?? 0) + 1;
  }
  return { activated: true, considered: data.length, outcomes };
}
