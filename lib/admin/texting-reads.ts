import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/export/paginate";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { dbErrorCode } from "@/lib/logging/error-class";
import { studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { readTextingFacts } from "@/lib/sms/texting-overview-read";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { sortRows, textingRow, type AnsweredRequest, type TextingRow } from "./texting-list";

type Sender = { studio_id: string; status: string; country: string | null; phone_number: string | null };
type Asked = { id: string; studio_id: string; status: string; requested_at: string; decided_at: string | null; decline_reason: string | null };
type Studio = { id: string; name: string; send_confirmation_sms: boolean | null; send_24h_sms_reminders: boolean | null; send_2h_sms_reminders: boolean | null; send_waitlist_invitation_sms: boolean | null };
export type TextingRecords = { rows: TextingRow[]; answered: AnsweredRequest[]; left: number };

const MOST = 100;
const AT_ONCE = 10;

// Constraint: only an owner's session may read the sender table, so the row from 0635 stands in for that one read.
function asOwnerRead(sender: Sender | null): SupabaseClient {
  const step = { select: () => step, eq: () => step, order: () => step, limit: () => step, maybeSingle: async () => ({ data: sender, error: null }) };
  return { from: () => step } as unknown as SupabaseClient;
}

// Constraint: null means that it could not be read; the page says so and never shows an empty list.
export async function loadTextingRecords(): Promise<TextingRecords | null> {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  try {
    const records = await admin.rpc("hone_texting_records");
    if (records.error) throw records.error;
    const { senders, requests } = records.data as { senders: Sender[]; requests: Asked[] };
    const started = new Set([...senders, ...requests].map((row) => row.studio_id));
    const { data, error } = await fetchAllRows<Studio>(async (from, to) => await admin.from("studios").select("id, name, send_confirmation_sms, send_24h_sms_reminders, send_2h_sms_reminders, send_waitlist_invitation_sms").order("name").order("id").range(from, to));
    if (error || !data) throw error ?? new Error("studios_unread");
    // Constraint: a studio on Hone's own sending list can text without ever asking, so it belongs here too.
    const studios = data.filter((studio) => started.has(studio.id) || studioMaySendSms(studio.id));
    const own = new Map(senders.map((row) => [row.studio_id, row]));
    const rows: TextingRow[] = [];
    for (let i = 0; i < Math.min(studios.length, MOST); i += AT_ONCE) {
      rows.push(...await Promise.all(studios.slice(i, Math.min(i + AT_ONCE, MOST)).map(async (studio) =>
        textingRow(studio.id, studio.name, await readTextingFacts({ session: asOwnerRead(own.get(studio.id) ?? null), admin, studio })))));
    }
    const names = new Map(studios.map((studio) => [studio.id, studio.name]));
    const answered = requests.filter((row) => row.status !== "awaiting_approval" && row.decided_at !== null)
      .map((row) => ({ id: row.id, studioId: row.studio_id, studio: names.get(row.studio_id) ?? "Removed studio", approved: row.status === "approved", at: row.decided_at!, reason: row.decline_reason }))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return { rows: sortRows(rows), answered, left: Math.max(0, studios.length - MOST) };
  } catch (reason) {
    console.error(JSON.stringify({ event: "admin_texting_read_failed", code: dbErrorCode(reason), timestamp: new Date().toISOString() }));
    return null;
  }
}
