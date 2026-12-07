import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clientDisplayName } from "@/lib/clients/identity";
import { fetchAllRows, type PageFactory } from "@/lib/export/paginate";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { graceSendsAppointmentText } from "./appointment-whole-gate";
import type { ConsentGateInput } from "./consent-gate";
import { readSmsPermissionFacts } from "./consent-ledger-store";
import { legacyConsentGraceWindow } from "./legacy-consent-grace";
import { formatGraceLastDay } from "./legacy-grace-format";
import { normalizePhoneForSms } from "./phone";
import { studioMaySendSms } from "./studio-allowlist";
import { readStudioSmsPauseState } from "./studio-pause";
import { resolveStudioSmsSender } from "./studio-sender";

export { formatGraceLastDay };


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
  notSending?: "paused" | "not_sending";
  onGrace: Array<{ clientId: string; displayName: string; renewal: GraceRenewal }>;
  uncheckedCount: number;
  listFailed?: true;
};

const BATCH = 10;

export type GraceSender = { ok: true; senderE164: string } | { ok: false; paused: boolean };

export async function readGraceSender(admin: SupabaseClient, studioId: string): Promise<GraceSender> {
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

export async function readGraceClientRows(makePage: PageFactory<GraceClientRow>): Promise<GraceClientRow[] | null> {
  const { data, error } = await fetchAllRows<GraceClientRow>(makePage, { rowKey: (r) => r.id });
  return error ? null : (data ?? []);
}

export type GraceStudioSwitches = Omit<ConsentGateInput["studio"], "id">;

export async function loadLegacyGraceRoster(a: {
  admin: SupabaseClient;
  studioId: string;
  switches: GraceStudioSwitches;
  env: Readonly<Record<string, string | undefined>>;
  now: Date;
  sender: GraceSender;
  clients: ReadonlyArray<GraceClientRow> | (() => Promise<ReadonlyArray<GraceClientRow> | null>);
}): Promise<LegacyGraceRoster | null> {
  const window = legacyConsentGraceWindow(a.env, a.now);
  if (!window || !window.studios.has(a.studioId.toLowerCase())) return null;
  const studio = { id: a.studioId, ...a.switches };
  if (studio.send_confirmation_sms !== true && studio.send_24h_sms_reminders !== true && studio.send_2h_sms_reminders !== true) return null;
  if (!a.sender.ok) return { until: window.until, onGrace: [], uncheckedCount: 0, notSending: a.sender.paused ? "paused" : "not_sending" };
  const sender = a.sender.senderE164;
  let rows: ReadonlyArray<GraceClientRow> | null;
  try {
    rows = typeof a.clients === "function" ? await a.clients() : a.clients;
  } catch {
    rows = null;
  }
  if (!rows) return { until: window.until, onGrace: [], uncheckedCount: 0, listFailed: true };
  const candidates = rows.filter((c) => c.sms_consent_at !== null && c.archived_at === null);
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
        const onGrace = graceSendsAppointmentText({ studio, client: c, facts: read.facts, sender, now: a.now });
        return onGrace ? ("grace" as const) : ("skip" as const);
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
  studioRow: { id: string } & GraceStudioSwitches,
  clients: () => Promise<ReadonlyArray<GraceClientRow> | null>,
): Promise<LegacyGraceRoster | null> {
  const studioId = studioRow.id;
  const switches = {
    send_confirmation_sms: studioRow.send_confirmation_sms,
    send_24h_sms_reminders: studioRow.send_24h_sms_reminders,
    send_2h_sms_reminders: studioRow.send_2h_sms_reminders,
  };
  const now = new Date();
  const window = legacyConsentGraceWindow(process.env, now);
  if (!window || !window.studios.has(studioId.toLowerCase())) return Promise.resolve(null);
  return (async () => {
    const admin = createAdminClient();
    const sender = await readGraceSender(admin, studioId);
    return loadLegacyGraceRoster({ admin, studioId, switches, env: process.env, now, sender, clients });
  })();
}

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
