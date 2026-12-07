import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clientDisplayName } from "@/lib/clients/identity";
import { fetchAllRows, type PageFactory } from "@/lib/export/paginate";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { currentSmsSender, smsSendVerdict } from "./consent-ledger";
import { readSmsPermissionFacts } from "./consent-ledger-store";
import { consentPredatesGrace, legacyConsentGraceWindow } from "./legacy-consent-grace";
import { normalizePhoneForSms } from "./phone";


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

export type GraceRenewal = "not_renewed";

export type LegacyGraceRoster = {
  until: Date;
  onGrace: Array<{ clientId: string; displayName: string; renewal: GraceRenewal }>;
  uncheckedCount: number;
  listFailed?: true;
};

const BATCH = 10;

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
