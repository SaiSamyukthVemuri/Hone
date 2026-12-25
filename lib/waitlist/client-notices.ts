import "server-only";

import { studioClosedByHone } from "@/lib/booking/client-self-service-policy";
import { isMissingColumnError } from "@/lib/db/missing-column";
import { emailWaitlistReference } from "@/lib/email/waitlist-reference";
import { studioClientContactEmail, studioEmailIdentity, type StudioEmailIdentity } from "@/lib/email/studio-identity";
import {
  buildWaitlistInvitationReminderEmail,
  buildWaitlistWithdrawnEmail,
} from "@/lib/email/templates/waitlist-client-notices";
import { invitationExpiryLabel } from "@/lib/waitlist/invitation-deadline";
import { resolveStudioSetting } from "@/lib/studio/settings";
import { WAITLIST_PATH } from "@/lib/waitlist/paths";

export const WAITLIST_REMINDER_TEMPLATE_KEY = "waitlist_invitation_reminder";
export const WAITLIST_WITHDRAWN_TEMPLATE_KEY = "waitlist_invitation_withdrawn";

export const REMINDER_WINDOW_MS = 24 * 60 * 60 * 1000;
export const REMINDER_MIN_LEFT_MS = 60 * 60 * 1000;
export const REMINDER_MIN_AGE_MS = 6 * 60 * 60 * 1000;
// Constraint: withdrawing an invitation, then removing that person in this window, sends one notice.
export const WITHDRAWN_SUPPRESS_SECONDS = 30 * 24 * 60 * 60;

// Constraint: ships off; owners can save their choice, but only an explicit "true" here sends anything.
export function waitlistClientEmailsActivated(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.HONE_WAITLIST_CLIENT_EMAILS_ENABLED === "true";
}

export type WaitlistNoticeOutcome =
  | "disabled"
  | "studio_switch_off"
  | "studio_closed"
  | "read_failed"
  | "stale"
  | "not_due"
  | "superseded"
  | "not_delivered"
  | "booked"
  | "client_requested"
  | "no_recipient"
  | "duplicate"
  | "suppressed"
  | "claim_failed"
  | "sent"
  | "send_failed"
  | "send_unrecorded";

type Row = Record<string, unknown>;
type Result<T> = { data: T; error: unknown };
type Query = {
  select: (c: string) => Query;
  eq: (c: string, v: unknown) => Query;
  maybeSingle: () => PromiseLike<Result<Row | null>>;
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
const STUDIO_COLUMNS = "id, name, timezone, owner_email, postcare_contact_email, hone_closed_at";

class ReadFailed extends Error {}

async function readStudioWithSwitch(admin: WaitlistNoticeAdmin, studioId: string, key: SwitchKey): Promise<Row | "off"> {
  const { data, error } = await admin.from("studios").select(`${STUDIO_COLUMNS}, ${key}`).eq("id", studioId).maybeSingle();
  // Constraint: 0522 may not be applied yet; a missing switch column is "off", never an error.
  if (error && isMissingColumnError(error as { code?: string; message?: string }, key)) return "off";
  if (error || !data) throw new ReadFailed("studios");
  return resolveStudioSetting(data as never, key) ? data : "off";
}

// Security: service_role holds nothing on the waitlist tables; 0522's studio-scoped reads are the only way in.
async function firstRow(read: PromiseLike<{ data: unknown; error: unknown }>): Promise<Row | null> {
  const { data, error } = await read;
  if (error || !Array.isArray(data)) throw new ReadFailed("waitlist");
  return (data[0] as Row | undefined) ?? null;
}

async function readInvitation(admin: WaitlistNoticeAdmin, studioId: string, invitationId: string): Promise<Row | null> {
  return firstRow(admin.rpc("read_waitlist_invitation_for_client_email", { p_studio_id: studioId, p_invitation_id: invitationId }));
}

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
  if (res.data === "in_flight") return "duplicate";
  if (res.data === "duplicate" || res.data === "suppressed") return res.data;
  if (res.data !== "claimed") return "claim_failed";
  let sent = false;
  try {
    sent = await deliver();
  } catch {
    sent = false;
  }
  const recorded = await admin.rpc("record_client_email_result", {
    p_studio_id: claim.studioId, p_template_key: claim.templateKey, p_dedupe_key: claim.dedupeKey, p_sent: sent,
  });
  if (recorded.error || recorded.data !== true) return "send_unrecorded";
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
    if (studioClosedByHone(studio)) return "studio_closed";
    const inv = await readInvitation(admin, studioId, invitationId);
    if (!inv) return "read_failed";
    if (inv.redeemed_at) return "booked";
    if (!invitationLiveAt(inv, now) || ms(inv.expires_at) - now < REMINDER_MIN_LEFT_MS) return "stale";
    if (ms(inv.expires_at) - now > REMINDER_WINDOW_MS || now - ms(inv.issued_at) < REMINDER_MIN_AGE_MS) return "not_due";
    if (inv.superseded !== false) return "superseded";
    // Constraint: the reminder points to the invitation email, so one that was refused or never sent gets no reminder.
    if (inv.delivery_disposition !== "accepted" && inv.delivery_disposition !== "unknown") return "not_delivered";
    if (inv.entry_status === "converted") return "booked";
    if (inv.entry_status !== "invited") return "stale";
    if (inv.withdrawal_requested !== false) return "client_requested";
    const to = typeof inv.entry_email === "string" ? inv.entry_email.trim() : "";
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
      const again = await readInvitation(admin, studioId, invitationId);
      if (!again || !invitationLiveAt(again, now) || again.entry_status !== "invited" || again.withdrawal_requested !== false) return false;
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
    if (studioClosedByHone(studio)) return "studio_closed";
    const entry = await firstRow(admin.rpc("read_waitlist_entry_for_client_email", { p_studio_id: studioId, p_entry_id: entryId }));
    if (!entry) return "read_failed";
    const expected = action === "release" ? "released" : "removed";
    if (entry.status === "converted") return "booked";
    if (entry.status !== expected) return "stale";
    if (entry.redeemed !== false) return "booked";
    if (entry.withdrawal_requested !== false) return "client_requested";
    const to = typeof entry.email === "string" ? entry.email.trim() : "";
    if (!to.includes("@")) return "no_recipient";

    const at = action === "release" ? entry.released_at : entry.removed_at;
    const withdrawnId = action === "release" && typeof entry.withdrawn_invitation_id === "string" ? entry.withdrawn_invitation_id : null;
    const email = buildWaitlistWithdrawnEmail({
      studioName: typeof studio.name === "string" ? studio.name : "",
      kind: withdrawnId ? "invitation_withdrawn" : "removed_from_waitlist",
      studioContactEmail: studioClientContactEmail(studio as never),
      reference: withdrawnId ? emailWaitlistReference(withdrawnId) : emailWaitlistReference(`entry:${entryId}`),
    });
    const stamp = Number.isFinite(ms(at)) ? ms(at) : "once";
    const dedupeKey = `entry:${entryId}:${action}:${stamp}`;
    const suppressKey = typeof entry.withdrawn_invitation_id === "string"
      ? `waitlist_invitation:${entry.withdrawn_invitation_id}`
      : `waitlist_entry:${entryId}`;
    return await claimSendRecord(deps, {
      studioId, templateKey: WAITLIST_WITHDRAWN_TEMPLATE_KEY, dedupeKey, suppressKey, suppressSeconds: WITHDRAWN_SUPPRESS_SECONDS,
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

const NOT_CONFIRMED: ReadonlySet<string> = new Set(["read_failed", "claim_failed", "send_failed", "send_unrecorded", "error"]);

export async function sendWaitlistWithdrawnNoticeSafely(
  args: { studioId: string; entryId: string; action: "release" | "remove" },
  deps?: WaitlistNoticeDeps,
): Promise<WaitlistNoticeOutcome | "error"> {
  if (!waitlistClientEmailsActivated(deps?.env)) return "disabled";
  let outcome: WaitlistNoticeOutcome | "error";
  try {
    outcome = await sendWaitlistWithdrawnNotice(args, deps ?? (await defaultDeps()));
  } catch {
    outcome = "error";
  }
  if (NOT_CONFIRMED.has(outcome)) {
    try {
      const { recordOpsAlert } = await import("@/lib/ops/alerts");
      await recordOpsAlert({
        severity: "warning",
        event: "waitlist_withdrawn_email_unconfirmed",
        message: "A studio withdrew a waitlist invitation or removed someone, but the email telling them was not confirmed.",
        studioId: args.studioId,
        route: WAITLIST_PATH,
        safeDetails: { email_template: WAITLIST_WITHDRAWN_TEMPLATE_KEY, waitlist_entry: args.entryId, action: args.action, outcome },
      });
    } catch {
    }
  }
  return outcome;
}

export const REMINDER_SWEEP_PAGE = 200;
export const REMINDER_SWEEP_BUDGET_MS = 40_000;

export async function runWaitlistInvitationReminderSweep(
  deps?: WaitlistNoticeDeps,
  clock: () => number = Date.now,
): Promise<{ activated: boolean; considered: number; outcomes: Record<string, number>; complete: boolean }> {
  if (!waitlistClientEmailsActivated(deps?.env)) return { activated: false, considered: 0, outcomes: {}, complete: true };
  const d = deps ?? (await defaultDeps());
  const now = (d.now ?? (() => new Date()))().getTime();
  const stopAt = clock() + REMINDER_SWEEP_BUDGET_MS;
  const outcomes: Record<string, number> = {};
  let considered = 0;
  let after: { expiresAt: string; id: string } | null = null;
  for (;;) {
    const page = await listDue(d.admin, now, after);
    for (const row of page) {
      if (clock() >= stopAt) return { activated: true, considered, outcomes, complete: false };
      let o: WaitlistNoticeOutcome | "error";
      try {
        o = await sendWaitlistInvitationReminder({ studioId: row.studioId, invitationId: row.id }, d);
      } catch {
        o = "error";
      }
      considered += 1;
      outcomes[o] = (outcomes[o] ?? 0) + 1;
    }
    if (page.length < REMINDER_SWEEP_PAGE) return { activated: true, considered, outcomes, complete: true };
    const last = page[page.length - 1];
    after = { expiresAt: last.expiresAt, id: last.id };
  }
}

async function listDue(admin: WaitlistNoticeAdmin, now: number, after: { expiresAt: string; id: string } | null) {
  const { data, error } = await admin.rpc("list_waitlist_invitations_to_remind", {
    p_expires_after: new Date(now + REMINDER_MIN_LEFT_MS).toISOString(),
    p_expires_by: new Date(now + REMINDER_WINDOW_MS).toISOString(),
    p_issued_by: new Date(now - REMINDER_MIN_AGE_MS).toISOString(),
    p_after_expires_at: after?.expiresAt ?? null,
    p_after_id: after?.id ?? null,
    p_limit: REMINDER_SWEEP_PAGE,
  });
  if (error || !Array.isArray(data)) throw new Error("waitlist_reminder_sweep_read_failed");
  return (data as Row[]).map((r) => ({ id: String(r.id), studioId: String(r.studio_id), expiresAt: String(r.expires_at) }));
}
