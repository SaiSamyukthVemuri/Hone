import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clientDisplayName } from "@/lib/clients/identity";
import { fetchAllRows, type PageFactory } from "@/lib/export/paginate";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { currentSmsSender, smsSendVerdict } from "./consent-ledger";
import { readSmsPermissionFacts } from "./consent-ledger-store";
import { consentPredatesGrace, legacyConsentGraceWindow } from "./legacy-consent-grace";
import { normalizePhoneForSms } from "./phone";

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
  onGrace: Array<{ clientId: string; displayName: string; renewal: GraceRenewal }>;
  /** Clients whose facts could not be read: shown as a count, never silently dropped. */
  uncheckedCount: number;
  /** The client list itself could not be read: the notice says so rather than claiming nobody is on grace. */
  listFailed?: true;
};

const BATCH = 10;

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
  sender: string | null;
  /** The studio's clients, or a reader called ONLY when the studio has a current grace (null = the read failed). */
  clients: ReadonlyArray<GraceClientRow> | (() => Promise<ReadonlyArray<GraceClientRow> | null>);
}): Promise<LegacyGraceRoster | null> {
  const window = legacyConsentGraceWindow(a.env, a.now);
  if (!window || !window.studios.has(a.studioId.toLowerCase())) return null;
  let rows: ReadonlyArray<GraceClientRow> | null;
  try {
    rows = typeof a.clients === "function" ? await a.clients() : a.clients;
  } catch {
    rows = null;
  }
  if (!rows) return { until: window.until, onGrace: [], uncheckedCount: 0, listFailed: true };
  // Only a consent recorded before the grace started is legacy (Codex P2 4820136861): the same rule the send path applies.
  const candidates = rows.filter(
    (c) => consentPredatesGrace(window, c.sms_consent_at) && c.archived_at === null && c.sms_opt_out_source !== "practitioner",
  );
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
        const v = smsSendVerdict(read.facts, { purpose: "appointment_reminders", sender: a.sender, rowStopAt, legacyGrace: true });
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
  return loadLegacyGraceRoster({ admin: createAdminClient(), studioId, env: process.env, now, sender: currentSmsSender(), clients });
}

export function formatGraceDate(until: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "long", day: "numeric" }).format(until);
}

export function graceNoticeText(count: number, until: Date, timeZone: string): string {
  return `Texts to ${count} ${count === 1 ? "client" : "clients"} continue under their earlier consent until ${formatGraceDate(until, timeZone)}.`;
}
