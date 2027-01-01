import "server-only";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { dbErrorCode } from "@/lib/logging/error-class";
import { costsWithoutPlan, readPaidNumbers, type PaidNumber } from "@/lib/sms/paid-numbers";
import { readOwnNumberPlan } from "@/lib/sms/own-number-plan";
import { studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { readStudioSmsPauseState } from "@/lib/sms/studio-pause";
import { createAdminClient } from "@/lib/supabase/admin-server";

export type SharedStudio = { studioId: string; state: string; today: number; month: number; usd: number };
export type SharedTextingOverview = { isOpen: boolean; changedAt: string | null; studiosIfOpen: number; studios: SharedStudio[]; failed: Map<string, number> };
export type TextingRow = {
  studioId: string; studio: string; ownNumber: boolean; state: string; paused: boolean; listed: boolean;
  today: number; month: number; usd: number; failed: number;
};

type SharedRow = { studio_id: string; state: string; parts_today: number; parts_month: number; estimated_usd: number };
type SharedRead = { is_open: boolean; changed_at: string | null; studios_if_open: number; studios: SharedRow[]; failed_this_month: Record<string, number> };
type OwnRow = { studio_id: string; account_state: string; parts_today: number; parts: number; estimated_usd: number };

const STATES: Record<string, string> = {
  on: "Can text", off: "Owner has not turned texts on", no_plan: "No running plan", paused: "Paused by Hone",
  not_open: "Canada is closed", own_number: "Has a number of its own", studio_closed: "Studio closed",
};
const NO_PLAN_FOR_NUMBER = "Number costs money, studio has no plan";
const UNREAD_STATE = "Could not be read";
const NAMES_AT_ONCE = 100;

export type PaidNumberRow = PaidNumber & { studio: string | null };

function unread(event: string, code: string): null {
  console.error(JSON.stringify({ event, code, timestamp: new Date().toISOString() }));
  return null;
}

export async function loadSharedTexting(): Promise<SharedTextingOverview | null> {
  await requirePlatformAdmin();
  const { data, error } = await createAdminClient().rpc("shared_texting_overview");
  const read = data as SharedRead | null;
  if (error || !read || typeof read.is_open !== "boolean" || !Array.isArray(read.studios)) return unread("admin_shared_texting_read_failed", dbErrorCode(error));
  return {
    isOpen: read.is_open, changedAt: read.changed_at, studiosIfOpen: read.studios_if_open,
    studios: read.studios.map((r) => ({ studioId: r.studio_id, state: r.state, today: Number(r.parts_today), month: Number(r.parts_month), usd: Number(r.estimated_usd) })),
    failed: new Map(Object.entries(read.failed_this_month).map(([id, n]) => [id, Number(n)])),
  };
}

async function studioNames(admin: ReturnType<typeof createAdminClient>, ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (let i = 0; i < ids.length; i += NAMES_AT_ONCE) {
    const { data, error } = await admin.from("studios").select("id, name").in("id", ids.slice(i, i + NAMES_AT_ONCE));
    if (error || !data) throw error ?? new Error("studios_unread");
    for (const s of data) names.set(s.id as string, s.name as string);
  }
  return names;
}

// Constraint: Twilio's cost figures come two days late, so this list never waits for them.
export async function loadPaidNumbers(): Promise<PaidNumberRow[] | null> {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const numbers = await readPaidNumbers(admin);
  if (!numbers) return unread("admin_paid_numbers_read_failed", "unknown");
  try {
    const names = await studioNames(admin, numbers.flatMap((n) => n.studioId ?? []));
    return numbers
      .map((n) => ({ ...n, studio: n.studioId ? (names.get(n.studioId) ?? null) : null }))
      .sort((a, b) => Number(costsWithoutPlan(b)) - Number(costsWithoutPlan(a)) || (a.studio ?? "").localeCompare(b.studio ?? ""));
  } catch (reason) {
    return unread("admin_paid_numbers_read_failed", dbErrorCode(reason));
  }
}

// Constraint: null means that it could not be read; the page says so and never shows an empty list.
export async function loadTextingRows(shared: SharedTextingOverview | null): Promise<TextingRow[] | null> {
  await requirePlatformAdmin();
  if (!shared) return null;
  const admin = createAdminClient();
  try {
    const own = await admin.rpc("texting_cost_overview");
    if (own.error || !Array.isArray(own.data)) throw own.error ?? new Error("texting_costs_unread");
    const rows = new Map<string, TextingRow>();
    const row = (studioId: string): TextingRow => {
      const known = rows.get(studioId) ?? {
        studioId, studio: "", ownNumber: false, state: "", paused: false, listed: studioMaySendSms(studioId), today: 0, month: 0, usd: 0, failed: shared.failed.get(studioId) ?? 0,
      };
      rows.set(studioId, known);
      return known;
    };
    // Constraint: a studio that moved to its own number this month used both, so the two are added.
    const add = (to: TextingRow, today: number, month: number, usd: number) => Object.assign(to, { today: to.today + today, month: to.month + month, usd: to.usd + usd });
    for (const s of shared.studios) Object.assign(add(row(s.studioId), s.today, s.month, s.usd), { state: STATES[s.state] ?? "Not texting", paused: s.state === "paused" });
    for (const o of (own.data as OwnRow[]).filter((r) => r.studio_id !== null)) {
      Object.assign(add(row(o.studio_id), Number(o.parts_today), Number(o.parts), Number(o.estimated_usd)), { ownNumber: true, state: o.account_state === "active" ? "Own number" : "Own number, stopped" });
    }
    for (const studioId of shared.failed.keys()) row(studioId);
    for (const [id, name] of await studioNames(admin, [...rows.keys()])) row(id).studio = name;
    for (const r of rows.values()) {
      if (!r.ownNumber) continue;
      const [pause, plan] = await Promise.all([readStudioSmsPauseState(admin, r.studioId), readOwnNumberPlan(admin, r.studioId)]);
      if (pause !== "not_paused") Object.assign(r, { paused: pause === "paused", state: pause === "paused" ? STATES.paused : UNREAD_STATE });
      if (plan === "no_plan") r.state = pause === "paused" ? `${STATES.paused}. ${NO_PLAN_FOR_NUMBER}` : NO_PLAN_FOR_NUMBER;
      if (plan === "unreadable") r.state = UNREAD_STATE;
    }
    return [...rows.values()].sort((a, b) => b.failed - a.failed || a.studio.localeCompare(b.studio));
  } catch (reason) {
    return unread("admin_texting_read_failed", dbErrorCode(reason));
  }
}
