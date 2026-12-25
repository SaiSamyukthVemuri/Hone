import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/export/paginate";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { dbErrorCode } from "@/lib/logging/error-class";
import { studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { readTextingFacts } from "@/lib/sms/texting-overview-read";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { sortRows, textingRow, type TextingRow, type TextingUse } from "./texting-list";

type Sender = { studio_id: string; status: string; country: string | null; phone_number: string | null };
type Studio = { id: string; name: string; send_confirmation_sms: boolean | null; send_24h_sms_reminders: boolean | null; send_2h_sms_reminders: boolean | null; send_waitlist_invitation_sms: boolean | null };
export type TextingRecords = { rows: TextingRow[]; left: number };
type Used = Omit<TextingUse, "failed">;
export type SharedTextingOverview = { isOpen: boolean; changedAt: string | null; studiosIfOpen: number; use: Map<string, Used>; failed: Map<string, number> };
type SharedRow = { studio_id: string; parts_today: number; parts_month: number; estimated_usd: number };
type SharedRead = { is_open: boolean; changed_at: string | null; studios_if_open: number; studios: SharedRow[]; failed_this_month: Record<string, number> };
type OwnRow = { studio_id: string; parts_today: number; parts: number; estimated_usd: number };

const MOST = 100;
const AT_ONCE = 10;

// Constraint: only an owner's session may read the sender table, so the row from 0635 stands in for that one read.
function asOwnerRead(sender: Sender | null): SupabaseClient {
  const step = { select: () => step, eq: () => step, order: () => step, limit: () => step, maybeSingle: async () => ({ data: sender, error: null }) };
  return { from: () => step } as unknown as SupabaseClient;
}

export async function loadSharedTexting(): Promise<SharedTextingOverview | null> {
  await requirePlatformAdmin();
  const { data, error } = await createAdminClient().rpc("shared_texting_overview");
  const read = data as SharedRead | null;
  if (error || !read || typeof read.is_open !== "boolean" || !Array.isArray(read.studios)) {
    console.error(JSON.stringify({ event: "admin_shared_texting_read_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return null;
  }
  return {
    isOpen: read.is_open, changedAt: read.changed_at, studiosIfOpen: read.studios_if_open,
    use: new Map(read.studios.map((row) => [row.studio_id, { today: Number(row.parts_today), month: Number(row.parts_month), usd: Number(row.estimated_usd) }])),
    failed: new Map(Object.entries(read.failed_this_month).map(([id, failed]) => [id, Number(failed)])),
  };
}

async function readOwnNumberUse(admin: SupabaseClient): Promise<Map<string, Used>> {
  const { data, error } = await admin.rpc("texting_cost_overview");
  if (error || !Array.isArray(data)) throw error ?? new Error("texting_costs_unread");
  return new Map((data as OwnRow[]).map((row) => [row.studio_id, { today: Number(row.parts_today), month: Number(row.parts), usd: Number(row.estimated_usd) }]));
}

const NONE: Used = { today: 0, month: 0, usd: 0 };
// Constraint: a studio that moved to its own number this month used both, so the two are added.
const added = (a: Used = NONE, b: Used = NONE): Used => ({ today: a.today + b.today, month: a.month + b.month, usd: a.usd + b.usd });

// Constraint: null means that it could not be read; the page says so and never shows an empty list.
export async function loadTextingRecords(shared: SharedTextingOverview | null): Promise<TextingRecords | null> {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  try {
    if (!shared) throw new Error("shared_texting_unread");
    const [records, ownUse] = await Promise.all([admin.rpc("hone_texting_records"), readOwnNumberUse(admin)]);
    if (records.error) throw records.error;
    const { senders } = records.data as { senders: Sender[] };
    const started = new Set([...senders.map((row) => row.studio_id), ...shared.use.keys()]);
    const { data, error } = await fetchAllRows<Studio>(async (from, to) => await admin.from("studios").select("id, name, send_confirmation_sms, send_24h_sms_reminders, send_2h_sms_reminders, send_waitlist_invitation_sms").order("name").order("id").range(from, to));
    if (error || !data) throw error ?? new Error("studios_unread");
    // Constraint: a studio on Hone's own sending list texts outside the rule of 0663, so it belongs here too.
    const studios = data.filter((studio) => started.has(studio.id) || studioMaySendSms(studio.id));
    const own = new Map(senders.map((row) => [row.studio_id, row]));
    const rows: TextingRow[] = [];
    for (let i = 0; i < Math.min(studios.length, MOST); i += AT_ONCE) {
      rows.push(...await Promise.all(studios.slice(i, Math.min(i + AT_ONCE, MOST)).map(async (studio) =>
        textingRow(studio.id, studio.name, await readTextingFacts({ session: asOwnerRead(own.get(studio.id) ?? null), admin, studio }),
          { ...added(shared.use.get(studio.id), ownUse.get(studio.id)), failed: shared.failed.get(studio.id) ?? 0 }, studioMaySendSms(studio.id)))));
    }
    return { rows: sortRows(rows), left: Math.max(0, studios.length - MOST) };
  } catch (reason) {
    console.error(JSON.stringify({ event: "admin_texting_read_failed", code: dbErrorCode(reason), timestamp: new Date().toISOString() }));
    return null;
  }
}