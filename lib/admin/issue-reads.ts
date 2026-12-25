import "server-only";
import { cache } from "react";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { dbErrorCode } from "@/lib/logging/error-class";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { loadOverview } from "./attention-reads";
import { loadBook, loadSample, pageClock } from "./business/book-reads";
import { standingAt } from "./business/definitions";
import { readFilters } from "./business/period";
import type { Sample } from "./business/sample";
import { alertIssues, factIssues, owedOf, sampleIssues, sortIssues, type AlertRow, type Issue, type Names, type Owed } from "./issues";

export const ALERTS_READ = 1000;
type Row = { id: string; created_at: string; severity: AlertRow["severity"]; event: string; studio_id: string | null; hidden_studio: string | null; appointment_id: string | null; stripe_payment_intent_id: string | null; stripe_event_id: string | null; manual_fee_attempt_id: string | null; attempt: string | null; payment: string | null; job: string | null };
const COLUMNS = "id, created_at, severity, event, studio_id, appointment_id, stripe_payment_intent_id, stripe_event_id, manual_fee_attempt_id, hidden_studio:safe_details->>studio_id, attempt:safe_details->>attempt_id, payment:safe_details->>payment_id, job:safe_details->>job";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (value: string | null) => (value && UUID.test(value) ? value : null);

const alertOf = (row: Row): AlertRow => {
  const attempt = uuid(row.attempt);
  return {
    id: row.id, at: new Date(row.created_at).toISOString(), event: row.event, severity: row.severity, studioId: row.studio_id ?? uuid(row.hidden_studio), attempt,
    record: attempt ?? row.payment ?? row.manual_fee_attempt_id ?? row.stripe_payment_intent_id ?? row.appointment_id ?? row.stripe_event_id ?? row.job ?? row.id,
  };
};

export async function readOpenAlerts(): Promise<{ alerts: AlertRow[]; total: number } | null> {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const { data, error, count } = await admin.from("ops_alerts").select(COLUMNS, { count: "exact" }).is("resolved_at", null).order("created_at", { ascending: false }).order("id").limit(ALERTS_READ);
  if (error || count === null) {
    console.error(JSON.stringify({ event: "admin_issue_read_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return null;
  }
  return { alerts: (data as unknown as Row[]).map(alertOf), total: count };
}

export type Issues = { issues: Issue[]; names: Names; owed: Owed; unread: string[]; now: string; sample: Sample | null; alertTotal: number | null };
export const loadIssues = cache(async (): Promise<Issues> => {
  await requirePlatformAdmin();
  const sample = await loadSample();
  if (sample) {
    const issues = sampleIssues(sample);
    return {
      issues, names: new Map(sample.book.studios.map((s) => [s.id, s.name])), owed: owedOf(standingAt(sample.book, Date.parse(sample.book.now)).values()), unread: [], now: sample.book.now, sample,
      alertTotal: issues.reduce((sum, issue) => sum + issue.alerts.length, 0),
    };
  }
  const [{ attention, studios, unread }, { book }, open] = await Promise.all([loadOverview(), loadBook(readFilters({}, await pageClock())), readOpenAlerts()]);
  const now = Date.parse(book.now), names = new Map(studios.map((s) => [s.id, s.name])), owed = owedOf(standingAt(book, now).values());
  return {
    issues: sortIssues([...alertIssues(open?.alerts ?? [], names), ...factIssues(attention, owed, now)]), names, owed, now: book.now, sample: null,
    unread: [...unread, ...(open ? [] : ["alerts"])], alertTotal: open?.total ?? null,
  };
});

export type Technical = { id: string; at: string; event: string; message: string; route: string | null; details: Record<string, unknown> };
export async function readTechnical(ids: readonly string[]): Promise<Technical[] | null> {
  if (ids.length === 0) return [];
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const { data, error } = await admin.from("ops_alerts").select("id, created_at, event, message, route, safe_details").in("id", [...ids]).order("created_at", { ascending: false });
  return error ? null : data.map((row) => ({ id: row.id, at: new Date(row.created_at).toISOString(), event: row.event, message: row.message, route: row.route, details: (row.safe_details ?? {}) as Record<string, unknown> }));
}

export type ReceiptState = "failed" | "unknown" | "sent" | "none";
// Security: only the state of the receipt email leaves this read, never the client, the amount or the card.
export async function readReceiptStates(attempts: readonly string[]): Promise<Map<string, ReceiptState> | null> {
  if (attempts.length === 0) return new Map();
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const { data, error } = await admin.from("payment_charge_attempts").select("id, status, receipt_status, refund_status, stripe_livemode").in("id", [...attempts]);
  if (error) return null;
  return new Map(data.map((row): [string, ReceiptState] => [row.id, row.receipt_status === "sent" ? "sent" : row.receipt_status === "sending" ? "unknown"
    : row.receipt_status === "failed" && row.status === "succeeded" && !row.refund_status && row.stripe_livemode === inferStripeLivemode() ? "failed" : "none"]));
}

export type PastAction = { id: string; cause: string; action: "resolved" | "reopened"; note: string; count: number; at: string; by: string; canReopen: boolean };
export const PAST_PAGE = 20;
export async function readPastActions(page: number): Promise<{ rows: PastAction[]; total: number; single: number } | null> {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const from = (page - 1) * PAST_PAGE;
  const [past, closed] = await Promise.all([
    admin.from("hone_issue_actions").select("id, cause, action, note, alert_ids, acted_at, acted_by_email", { count: "exact" }).order("acted_at", { ascending: false }).order("id").range(from, from + PAST_PAGE - 1),
    admin.from("ops_alerts").select("id", { count: "exact", head: true }).not("resolved_at", "is", null),
  ]);
  if (past.error || closed.error) return null;
  const ids = past.data.filter((row) => row.action === "resolved").map((row) => row.id);
  const again = ids.length === 0 ? { data: [], error: null } : await admin.from("hone_issue_actions").select("reopens").in("reopens", ids);
  if (again.error) return null;
  const reopened = new Set(again.data.map((row) => row.reopens));
  return {
    total: past.count ?? 0, single: closed.count ?? 0,
    rows: past.data.map((row) => ({ id: row.id, cause: row.cause, action: row.action as PastAction["action"], note: row.note, count: row.alert_ids.length, at: new Date(row.acted_at).toISOString(), by: row.acted_by_email, canReopen: row.action === "resolved" && !reopened.has(row.id) })),
  };
}

export type ClosedAlert = { id: string; at: string; closedAt: string; event: string; note: string | null; studioId: string | null };
export async function readClosedAlerts(): Promise<ClosedAlert[] | null> {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const { data, error } = await admin.from("ops_alerts").select("id, created_at, resolved_at, event, resolution_note, studio_id").not("resolved_at", "is", null).order("resolved_at", { ascending: false }).limit(50);
  return error ? null : data.map((row) => ({ id: row.id, at: new Date(row.created_at).toISOString(), closedAt: new Date(row.resolved_at!).toISOString(), event: row.event, note: row.resolution_note, studioId: row.studio_id }));
}
