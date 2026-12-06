import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clientDisplayName } from "@/lib/clients/identity";
import { fetchAllRows, type PageFactory } from "@/lib/export/paginate";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { smsSendVerdict } from "./consent-ledger";
import { readSmsPermissionFacts } from "./consent-ledger-store";
import { legacyConsentGraceWindow } from "./legacy-consent-grace";
import { normalizePhoneForSms } from "./phone";
import { studioMaySendSms } from "./studio-allowlist";
import { readStudioSmsPauseState } from "./studio-pause";
import { resolveStudioSmsSender } from "./studio-sender";

// Sam, 6 Dec: the legacy-consent grace is VISIBLE to the practitioner. This builds who is on it: an active client with an old row-only
// consent, no worded consent (0409) and no standing STOP, judged by the SAME verdict the send path uses, for a reminder. Nothing is read
// when the studio has no current grace. The phone is used only to read the 0410 facts; it is never returned.

export type GraceClientRow = {
  id: string;
  name: string | null;
  preferred_name?: string | null;
  phone: string | null;
  sms_consent_at: string | null;
  sms_opt_out_source: "twilio_stop" | "practitioner" | null;
  sms_opted_out_at: string | null;
  archived_at: string | null;
};

/** The consent-renewal status. The sms-copy lane's request path adds "requested" and "declined". */
export type GraceRenewal = "not_renewed";

export type LegacyGraceRoster = {
  until: Date;
  /**
   * The studio's own sender does not resolve, so it sends NO text at all and nobody is on grace (Privacy addendum L). The notice says
   * texts are not being sent ("paused" only when the operator pause is read as set); no client list, no "continue" claim, no badge.
   */
  notSending?: "paused" | "not_sending";
  onGrace: Array<{ clientId: string; displayName: string; renewal: GraceRenewal }>;
  /** Clients whose facts could not be read: shown as a count, never silently dropped. */
  uncheckedCount: number;
  /** The client list itself could not be read: the notice says so rather than claiming nobody is on grace. */
  listFailed?: true;
};

const BATCH = 10;

/**
 * The studio's own approved sender, as the send path resolves it, for a studio on the pilot allowlist; when there is none, whether an
 * operator pause is the reason.
 */
export type GraceSender = { ok: true; senderE164: string } | { ok: false; paused: boolean };

export async function readGraceSender(admin: SupabaseClient, studioId: string): Promise<GraceSender> {
  // A studio off the pilot allowlist sends nothing at all (passesConsentGate's first check; Codex P2 4818895769).
  if (!studioMaySendSms(studioId)) return { ok: false, paused: false };
  let resolved: Awaited<ReturnType<typeof resolveStudioSmsSender>> | null = null;
  try {
    resolved = await resolveStudioSmsSender(admin, studioId);
  } catch {
    resolved = null;
  }
  if (resolved?.ok) return { ok: true, senderE164: resolved.senderE164 };
  return { ok: false, paused: (await readStudioSmsPauseState(admin, studioId)) === "paused" };
}

/**
 * EVERY matching client, not the first 1000 (PostgREST's max_rows) (Codex P2 4818680409). Pages through the shared export paginator
 * with the boundary check keyed on `id`, so the caller's page factory must order by `id` and select it. Any page failure, or the table
 * moving under the read, returns null: the roster then shows "could not be loaded", never a partial list presented as complete.
 */
export async function readGraceClientRows(makePage: PageFactory<GraceClientRow>): Promise<GraceClientRow[] | null> {
  const { data, error } = await fetchAllRows<GraceClientRow>(makePage, { rowKey: (r) => r.id });
  return error ? null : (data ?? []);
}

export async function loadLegacyGraceRoster(a: {
  admin: SupabaseClient;
  studioId: string;
  env: Readonly<Record<string, string | undefined>>;
  now: Date;
  sender: GraceSender;
  /** The studio's clients, or a reader called ONLY when the studio has a current grace (null = the read failed). */
  clients: ReadonlyArray<GraceClientRow> | (() => Promise<ReadonlyArray<GraceClientRow> | null>);
}): Promise<LegacyGraceRoster | null> {
  const window = legacyConsentGraceWindow(a.env, a.now);
  if (!window || !window.studios.has(a.studioId.toLowerCase())) return null;
  // No resolvable sender: the send path sends nothing from this studio, so nothing continues and no client list is read.
  if (!a.sender.ok) return { until: window.until, onGrace: [], uncheckedCount: 0, notSending: a.sender.paused ? "paused" : "not_sending" };
  const sender = a.sender.senderE164;
  let rows: ReadonlyArray<GraceClientRow> | null;
  try {
    rows = typeof a.clients === "function" ? await a.clients() : a.clients;
  } catch {
    rows = null;
  }
  if (!rows) return { until: window.until, onGrace: [], uncheckedCount: 0, listFailed: true };
  const candidates = rows.filter((c) => c.sms_consent_at !== null && c.archived_at === null && c.sms_opt_out_source !== "practitioner");
  const onGrace: LegacyGraceRoster["onGrace"] = [];
  let uncheckedCount = 0;
  for (let i = 0; i < candidates.length; i += BATCH) {
    const batch = candidates.slice(i, i + BATCH);
    const results = await Promise.all(
      batch.map(async (c) => {
        const phone = normalizePhoneForSms(c.phone);
        if (!phone) return "skip" as const;
        const rowStopAt = c.sms_opt_out_source === "twilio_stop" ? c.sms_opted_out_at : null;
        const read = await readSmsPermissionFacts(a.admin, a.studioId, phone, rowStopAt);
        if (!read.ok) return "unchecked" as const;
        const v = smsSendVerdict(read.facts, { purpose: "appointment_reminders", sender, rowStopAt, legacyGrace: true });
        return v.ok && v.grace ? ("grace" as const) : ("skip" as const);
      }),
    );
    results.forEach((r, j) => {
      if (r === "unchecked") uncheckedCount += 1;
      if (r === "grace") onGrace.push({ clientId: batch[j].id, displayName: clientDisplayName(batch[j]), renewal: "not_renewed" });
    });
  }
  return { until: window.until, onGrace, uncheckedCount };
}

/**
 * For a page: the studio's roster with today's sender and clock. The service-role client is used ONLY for 0410's
 * sms_send_permission_facts (service_role only), for this server-resolved studio, and only when that studio has a current grace.
 */
export function loadStudioLegacyGraceRoster(
  studioId: string,
  clients: () => Promise<ReadonlyArray<GraceClientRow> | null>,
): Promise<LegacyGraceRoster | null> {
  const now = new Date();
  const window = legacyConsentGraceWindow(process.env, now);
  if (!window || !window.studios.has(studioId.toLowerCase())) return Promise.resolve(null);
  return (async () => {
    const admin = createAdminClient();
    // HON-93: the studio's OWN approved sender, as the send path uses. Without one (none approved, ambiguous, unreadable or paused) the
    // send path sends nothing, so the roster reports the not-sending state instead of a list (Privacy addendum L).
    const sender = await readGraceSender(admin, studioId);
    return loadLegacyGraceRoster({ admin, studioId, env: process.env, now, sender, clients });
  })();
}

/**
 * The LAST day texts are sent under the grace, for "through {last day}" (Privacy addendum O.2 note 2: one meaning on every surface). UNTIL
 * is exclusive, so this is the studio-local calendar day before UNTIL's local day: a calendar step, not 24 hours, so a DST change cannot
 * move it. It never names a day on which texts stop. Copy only: the grace config and its end are unchanged.
 */
export function formatGraceLastDay(until: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(until);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const lastDay = new Date(Date.UTC(n("year"), n("month") - 1, n("day") - 1, 12));
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" }).format(lastDay);
}

/** The chart badge's end date: only for a client on grace, never in the not-sending state. */
export function graceUntilFor(roster: LegacyGraceRoster | null, clientId: string): Date | null {
  if (!roster || roster.notSending) return null;
  return roster.onGrace.some((c) => c.clientId === clientId) ? roster.until : null;
}

export function notSendingNoticeText(state: NonNullable<LegacyGraceRoster["notSending"]>): string {
  return state === "paused" ? "Texts from this studio are paused right now." : "Texts are not being sent from this studio right now.";
}

export function graceNoticeText(count: number, until: Date, timeZone: string): string {
  return `Texts to ${count} ${count === 1 ? "client" : "clients"} continue under their earlier consent through ${formatGraceLastDay(until, timeZone)}.`;
}
