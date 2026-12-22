import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendWaitlistEmailIdempotent, type IdempotentEmailTransport } from "@/lib/email/new-client-waitlist-send";
import { buildWaitlistDeclineOwnerEmail } from "@/lib/email/templates/waitlist-decline-owner";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { readFollowUpStatuses } from "./followups-owner";
import { waitlistDeclineAnswersEnabled } from "./decline-answers-gate";
import { emptyOutboxCounts, type OutboxCounts } from "./decline-status-lines";
import {
  DECLINE_OWNER_EMAIL_MAX_ATTEMPTS,
  DECLINE_OWNER_EMAIL_FAILED_NOTICE_CAP,
  DECLINE_OWNER_EMAIL_FAILED_NOTICE_DAYS,
  DECLINE_OWNER_EMAIL_FAILED_NOTICE_MAX_PAGES,
  DECLINE_OWNER_EMAIL_FAILED_NOTICE_PAGE_ROWS,
  DECLINE_OWNER_EMAIL_BATCH_SIZE,
  DECLINE_OWNER_EMAIL_SWEEP_BUDGET_MS,
  DECLINE_OWNER_EMAIL_RETRY_WINDOW_HOURS,
  DECLINE_OWNER_EMAIL_STALE_CLAIM_MINUTES,
  declineOwnerEmailActivation,
  declineOwnerEmailEarliestEligible,
  declineOwnerEmailRowEligible,
} from "./decline-owner-email-gate";

export type ErrorCode =
  | "provider_rejected"
  | "provider_unavailable"
  | "timeout"
  | "not_owner"
  | "unverified"
  | "no_recipient"
  | "unknown";

type Row = {
  id: string;
  studio_id: string;
  invitation_id: string;
  recipient_practitioner_id: string;
  status: "held" | "sending" | "sent" | "failed" | "cancelled";
  attempt_count: number;
  claimed_at: string | null;
};

export type RowResult = "sent" | "failed" | "cancelled" | "skipped";

export type DispatchSummary = { sent: number; failed: number; cancelled: number; skipped: number; remaining: number };

type Deps = {
  admin: SupabaseClient;
  transport?: IdempotentEmailTransport | null;
  now?: () => Date;
  clock?: () => number;
  budgetMs?: number;
  appOrigin?: () => string;
};

function log(event: string, fields: Record<string, string | number>): void {
  try {
    console.error(JSON.stringify({ event, ...fields, timestamp: new Date().toISOString() }));
  } catch {
  }
}

const COLUMNS = "id,studio_id,invitation_id,recipient_practitioner_id,status,attempt_count,claimed_at";

async function claim(admin: SupabaseClient, row: Row, now: Date): Promise<Row | null> {
  let q = admin
    .from("waitlist_decline_owner_emails")
    .update({ status: "sending", attempt_count: row.attempt_count + 1, claimed_at: now.toISOString(), updated_at: now.toISOString() })
    .eq("id", row.id)
    .eq("status", row.status)
    .eq("attempt_count", row.attempt_count);
  if (row.status === "sending") q = row.claimed_at ? q.eq("claimed_at", row.claimed_at) : q.is("claimed_at", null);
  const { data, error } = await q.select(COLUMNS);
  if (error || !Array.isArray(data) || data.length !== 1) return null;
  return data[0] as Row;
}

async function settle(
  admin: SupabaseClient,
  row: Row,
  patch: { status: "sent" | "failed" | "cancelled"; last_error_code?: ErrorCode; provider_message_id?: string; sent_at?: string; attempt_count?: number },
  now: Date,
): Promise<void> {
  await admin
    .from("waitlist_decline_owner_emails")
    .update({ ...patch, updated_at: now.toISOString() })
    .eq("id", row.id)
    .eq("status", "sending")
    .eq("attempt_count", row.attempt_count);
}

type Recipient = { ok: true; email: string } | { ok: false; code: "not_owner" | "unverified" | "no_recipient" | "unknown" };

async function resolveRecipient(admin: SupabaseClient, row: Row): Promise<Recipient> {
  try {
    const { data, error } = await admin
      .from("practitioners")
      .select("id,studio_id,role,active,user_id")
      .eq("id", row.recipient_practitioner_id)
      .maybeSingle();
    if (error) return { ok: false, code: "unknown" };
    if (!data) return { ok: false, code: "no_recipient" };
    const p = data as { studio_id: string; role: string; active: boolean; user_id: string | null };
    if (p.studio_id !== row.studio_id || p.role !== "owner" || p.active !== true) return { ok: false, code: "not_owner" };
    if (!p.user_id) return { ok: false, code: "unverified" };
    const got = await admin.auth.admin.getUserById(p.user_id);
    if (got.error || !got.data?.user) return { ok: false, code: "unknown" };
    const u = got.data.user;
    if (!u.email_confirmed_at || !u.email) return { ok: false, code: "unverified" };
    return { ok: true, email: u.email };
  } catch {
    return { ok: false, code: "unknown" };
  }
}

async function sendOne(deps: Deps, row: Row, now: Date): Promise<RowResult> {
  const claimed = await claim(deps.admin, row, now);
  if (!claimed) return "skipped";

  const recipient = await resolveRecipient(deps.admin, claimed);
  if (!recipient.ok) {
    if (recipient.code === "unknown") {
      await settle(deps.admin, claimed, { status: "failed", last_error_code: "unknown" }, now);
      return "failed";
    }
    await settle(deps.admin, claimed, { status: "cancelled", last_error_code: recipient.code }, now);
    return "cancelled";
  }

  let origin: string;
  try {
    origin = (deps.appOrigin ?? getRequiredAppOrigin)();
  } catch {
    await settle(deps.admin, claimed, { status: "failed", last_error_code: "unknown" }, now);
    return "failed";
  }
  const mail = buildWaitlistDeclineOwnerEmail({ appOrigin: origin });
  const outcome = await sendWaitlistEmailIdempotent({
    namespace: "studio",
    studioId: claimed.studio_id,
    eventScope: `decline-owner/${claimed.invitation_id}/${claimed.recipient_practitioner_id}`,
    to: recipient.email,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    eventOnlyKey: true,
    ...(deps.transport !== undefined ? { transport: deps.transport } : {}),
  });

  if (outcome.status === "accepted") {
    await settle(deps.admin, claimed, { status: "sent", provider_message_id: outcome.messageId, sent_at: now.toISOString() }, now);
    return "sent";
  }
  if (outcome.status === "rejected" && outcome.code === "invalid_idempotent_request") {
    await settle(deps.admin, claimed, { status: "failed", last_error_code: "provider_rejected", attempt_count: DECLINE_OWNER_EMAIL_MAX_ATTEMPTS }, now);
    return "failed";
  }
  const code: ErrorCode = outcome.status === "ambiguous" ? "timeout" : "provider_rejected";
  await settle(deps.admin, claimed, { status: "failed", last_error_code: code }, now);
  return "failed";
}

async function expireUnsent(admin: SupabaseClient, since: Date, windowStart: Date, staleBefore: string, now: Date): Promise<void> {
  const patch = { status: "failed", last_error_code: "unknown" satisfies ErrorCode, updated_at: now.toISOString() };
  try {
    await admin
      .from("waitlist_decline_owner_emails")
      .update(patch)
      .eq("status", "held")
      .gte("created_at", since.toISOString())
      .lt("created_at", windowStart.toISOString());
    await admin
      .from("waitlist_decline_owner_emails")
      .update(patch)
      .eq("status", "sending")
      .lt("claimed_at", staleBefore)
      .gte("created_at", since.toISOString())
      .lt("created_at", windowStart.toISOString());
    await admin
      .from("waitlist_decline_owner_emails")
      .update(patch)
      .eq("status", "sending")
      .lt("claimed_at", staleBefore)
      .gte("created_at", since.toISOString())
      .gte("attempt_count", DECLINE_OWNER_EMAIL_MAX_ATTEMPTS);
  } catch {
    log("decline_owner_email_expire_failed", { code: "unknown" });
  }
}

export async function dispatchDeclineOwnerEmail(deps: Deps, scope: { invitationId?: string } = {}): Promise<DispatchSummary> {
  const summary: DispatchSummary = { sent: 0, failed: 0, cancelled: 0, skipped: 0, remaining: 0 };
  try {
    const activation = declineOwnerEmailActivation();
    if (!activation.enabled) return summary;
    const now = (deps.now ?? (() => new Date()))();
    const staleBefore = new Date(now.getTime() - DECLINE_OWNER_EMAIL_STALE_CLAIM_MINUTES * 60_000).toISOString();

    const windowStart = new Date(now.getTime() - DECLINE_OWNER_EMAIL_RETRY_WINDOW_HOURS * 3_600_000);
    const earliest = declineOwnerEmailEarliestEligible(activation.since, now);
    await expireUnsent(deps.admin, activation.since, windowStart, staleBefore, now);

    const clock = deps.clock ?? (() => Date.now());
    const budget = deps.budgetMs ?? DECLINE_OWNER_EMAIL_SWEEP_BUDGET_MS;
    const startedAt = clock();
    const eligible = (after: string | null, head: boolean) => {
      let q = deps.admin
        .from("waitlist_decline_owner_emails")
        .select(COLUMNS, head ? { count: "exact", head: true } : undefined)
        .gte("created_at", earliest.toISOString())
        .lt("attempt_count", DECLINE_OWNER_EMAIL_MAX_ATTEMPTS)
        .or(`status.in.(held,failed),and(status.eq.sending,claimed_at.lt.${staleBefore})`);
      if (scope.invitationId) q = q.eq("invitation_id", scope.invitationId);
      if (after) q = q.gt("id", after);
      return q;
    };
    let after: string | null = null;
    for (;;) {
      const { data, error } = await eligible(after, false).order("id", { ascending: true }).limit(DECLINE_OWNER_EMAIL_BATCH_SIZE);
      if (error || !Array.isArray(data)) {
        summary.remaining = -1;
        log("decline_owner_email_read_failed", { code: "read_error" });
        break;
      }
      if (data.length === 0) break;
      let stoppedEarly = false;
      for (const row of data as Row[]) {
        if (clock() - startedAt >= budget) {
          stoppedEarly = true;
          break;
        }
        after = row.id;
        try {
          summary[await sendOne(deps, row, now)] += 1;
        } catch {
          summary.failed += 1;
        }
      }
      if (stoppedEarly) {
        const rest = await eligible(after, true);
        summary.remaining = !rest.error && typeof rest.count === "number" ? rest.count : -1;
        log("decline_owner_email_budget_spent", { remaining: summary.remaining });
        break;
      }
      if (data.length < DECLINE_OWNER_EMAIL_BATCH_SIZE) break;
    }
    if (summary.failed > 0) log("decline_owner_email_failures", { failed: summary.failed });
  } catch {
    summary.remaining = -1;
    log("decline_owner_email_dispatch_threw", { code: "unknown" });
  }
  return summary;
}

export type DeclineEmailStatus = { kind: "unknown" } | { kind: "ok"; failed: number; atLeast?: boolean };

export async function getDeclineEmailStatus(admin: SupabaseClient, studioId: string, actorUserId: string | null, now: Date = new Date()): Promise<DeclineEmailStatus> {
  try {
    const activation = declineOwnerEmailActivation();
    if (!activation.enabled) return { kind: "ok", failed: 0 };
    if (!waitlistDeclineAnswersEnabled()) {
      const recent = new Date(now.getTime() - DECLINE_OWNER_EMAIL_FAILED_NOTICE_DAYS * 86_400_000);
      const from = recent > activation.since ? recent : activation.since;
      const { count, error } = await admin
        .from("waitlist_decline_owner_emails")
        .select("id", { count: "exact", head: true })
        .eq("studio_id", studioId)
        .eq("status", "failed")
        .gte("created_at", from.toISOString());
      if (error || typeof count !== "number") return { kind: "unknown" };
      return { kind: "ok", failed: count };
    }
    if (!actorUserId) return { kind: "unknown" };
    const seen = new Set<string>();
    let open = 0;
    let after: string | null = null;
    for (let page = 0; page < DECLINE_OWNER_EMAIL_FAILED_NOTICE_MAX_PAGES; page += 1) {
      let q = admin
        .from("waitlist_decline_owner_emails")
        .select("id,invitation_id")
        .eq("studio_id", studioId)
        .eq("status", "failed")
        .gte("created_at", activation.since.toISOString())
        .order("id", { ascending: true })
        .limit(DECLINE_OWNER_EMAIL_FAILED_NOTICE_PAGE_ROWS);
      if (after) q = q.gt("id", after);
      const { data, error } = await q;
      if (error || !Array.isArray(data)) return { kind: "unknown" };
      const rows = data as Array<{ id?: unknown; invitation_id?: unknown }>;
      const fresh: string[] = [];
      for (const r of rows) {
        if (typeof r.invitation_id === "string" && !seen.has(r.invitation_id)) {
          seen.add(r.invitation_id);
          fresh.push(r.invitation_id);
        }
      }
      if (fresh.length > 0) {
        const st = await readFollowUpStatuses(studioId, actorUserId, fresh);
        if (st.kind !== "ok") return { kind: "unknown" };
        for (const id of fresh) if (st.byInvitation.get(id) === "open") open += 1;
        if (open >= DECLINE_OWNER_EMAIL_FAILED_NOTICE_CAP) return { kind: "ok", failed: DECLINE_OWNER_EMAIL_FAILED_NOTICE_CAP, atLeast: true };
      }
      if (rows.length < DECLINE_OWNER_EMAIL_FAILED_NOTICE_PAGE_ROWS) return { kind: "ok", failed: open };
      const last = rows[rows.length - 1]?.id;
      if (typeof last !== "string") return { kind: "unknown" };
      after = last;
    }
    return open > 0 ? { kind: "ok", failed: open, atLeast: true } : { kind: "unknown" };
  } catch {
    return { kind: "unknown" };
  }
}

export async function loadDeclineEmailStatus(studioId: string, actorUserId: string | null): Promise<DeclineEmailStatus> {
  try {
    return await getDeclineEmailStatus(createAdminClient(), studioId, actorUserId);
  } catch {
    return { kind: "unknown" };
  }
}

const OUTBOX_READ_CHUNK = 50;
const OUTBOX_READ_ROW_CEILING = 1000;

export async function loadOutboxCounts(studioId: string, invitationIds: string[], now: Date = new Date()): Promise<Map<string, OutboxCounts> | null> {
  const out = new Map<string, OutboxCounts>();
  const ids = [...new Set(invitationIds)];
  if (ids.length === 0) return out;
  try {
    const activation = declineOwnerEmailActivation();
    const admin = createAdminClient();
    const rows: Array<{ invitation_id?: unknown; status?: unknown; created_at?: unknown }> = [];
    for (let i = 0; i < ids.length; i += OUTBOX_READ_CHUNK) {
      const { data, error } = await admin
        .from("waitlist_decline_owner_emails")
        .select("invitation_id,status,created_at")
        .eq("studio_id", studioId)
        .in("invitation_id", ids.slice(i, i + OUTBOX_READ_CHUNK))
        .limit(OUTBOX_READ_ROW_CEILING);
      if (error || !Array.isArray(data) || data.length >= OUTBOX_READ_ROW_CEILING) return null;
      rows.push(...(data as typeof rows));
    }
    for (const r of rows) {
      if (typeof r.invitation_id !== "string" || typeof r.status !== "string") continue;
      const c = out.get(r.invitation_id) ?? emptyOutboxCounts();
      if (r.status === "held" && activation.enabled && !(typeof r.created_at === "string" && declineOwnerEmailRowEligible(r.created_at, activation.since, now))) {
        c.notSent += 1;
      } else if (r.status in c && r.status !== "notSent") {
        c[r.status as keyof OutboxCounts] += 1;
      }
      out.set(r.invitation_id, c);
    }
    return out;
  } catch {
    return null;
  }
}
