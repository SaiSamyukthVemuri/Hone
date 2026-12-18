import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { FRONT_DESK_ROLLOUT_KEY, parseFrontDeskListing, type FrontDeskListing } from "@/lib/rollouts/front-desk-admin";


export type FrontDeskKey = { mode: "off" | "pilot"; listed: { studioId: string; name: string }[] };

export function parseFrontDeskKey(rows: unknown): FrontDeskKey | null {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const mode = (rows[0] as Record<string, unknown>)?.mode;
  if (mode !== "off" && mode !== "pilot") return null;
  const listed: FrontDeskKey["listed"] = [];
  for (const r of rows as Record<string, unknown>[]) {
    if (r.mode !== mode) return null;
    if (r.studio_id === null || r.studio_id === undefined) continue;
    if (typeof r.studio_id !== "string") return null;
    listed.push({ studioId: r.studio_id, name: typeof r.studio_name === "string" ? r.studio_name : "Unnamed studio" });
  }
  return { mode, listed };
}

export async function readFrontDeskKey(): Promise<FrontDeskKey | null> {
  const { data, error } = await createAdminClient().rpc("list_platform_rollout", { p_key: FRONT_DESK_ROLLOUT_KEY });
  return error ? null : parseFrontDeskKey(data);
}

export type StudioFrontDesk = {
  studioId: string;
  name: string;
  listing: FrontDeskListing;
  listedWhileKeyOff: boolean;
  otherStudiosListedWhileOff: number;
};

export async function readStudioFrontDesk(studioId: string): Promise<StudioFrontDesk | "not_found" | null> {
  const admin = createAdminClient();
  const [studio, list, key] = await Promise.all([
    admin.from("studios").select("id, name").eq("id", studioId).maybeSingle(),
    admin.rpc("admin_list_front_desk", { p_studio_id: studioId }),
    readFrontDeskKey(),
  ]);
  if (studio.error) return null;
  if (!studio.data) return "not_found";
  const listing = list.error ? null : parseFrontDeskListing(list.data);
  if (!listing || !key) return null;
  const listed = key.listed.some((s) => s.studioId === studioId);
  return {
    studioId,
    name: (studio.data as { name: string }).name,
    listing,
    listedWhileKeyOff: key.mode === "off" && listed,
    otherStudiosListedWhileOff: key.mode === "off" ? key.listed.filter((s) => s.studioId !== studioId).length : 0,
  };
}

export type FrontDeskAuditRow = { created_at: string; actor_email: string | null; target_type: string; target_id: string | null; action: string; metadata: unknown };
export type FrontDeskHistoryEntry = { at: string; actorEmail: string | null; summary: string };

const num = (m: unknown, k: string): number | null => {
  const v = m && typeof m === "object" ? (m as Record<string, unknown>)[k] : undefined;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
};
const seats = (n: number) => `${n} receptionist ${n === 1 ? "seat" : "seats"}`;

function describe(row: FrontDeskAuditRow): string | null {
  const m = row.metadata;
  switch (row.action) {
    case "front_desk_studio_enabled": {
      const after = num(m, "seat_limit_after");
      return after === null ? "Turned on" : `Turned on with ${seats(after)}`;
    }
    case "front_desk_studio_seat_limit_set": {
      const before = num(m, "seat_limit_before");
      const after = num(m, "seat_limit_after");
      return before === null || after === null ? "Seat limit changed" : `Seat limit changed from ${before} to ${after}`;
    }
    case "front_desk_studio_disabled": {
      const revoked = num(m, "invitations_revoked") ?? 0;
      return revoked > 0 ? `Turned off; ${revoked} pending receptionist ${revoked === 1 ? "invitation" : "invitations"} cancelled` : "Turned off";
    }
    case "front_desk_seats_granted": {
      const n = num(m, "seats");
      return n === null ? "Seats granted" : `${seats(n)} granted`;
    }
    case "front_desk_seats_revoked": {
      const n = num(m, "seats");
      return n === null ? "Seats revoked" : `${seats(n)} revoked`;
    }
    case "platform_rollout_studio_added":
      return row.target_id === FRONT_DESK_ROLLOUT_KEY ? "Turned on" : null;
    case "platform_rollout_studio_removed":
      return row.target_id === FRONT_DESK_ROLLOUT_KEY ? "Turned off" : null;
    default:
      return null;
  }
}

export function summarizeFrontDeskHistory(rows: readonly FrontDeskAuditRow[], limit = 10): FrontDeskHistoryEntry[] {
  const summarized = new Set(rows.filter((r) => r.target_type === "front_desk").map((r) => r.created_at));
  const out: FrontDeskHistoryEntry[] = [];
  for (const r of [...rows].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))) {
    if (r.target_type !== "front_desk" && summarized.has(r.created_at)) continue;
    const summary = describe(r);
    if (summary) out.push({ at: r.created_at, actorEmail: r.actor_email, summary });
    if (out.length >= limit) break;
  }
  return out;
}

export async function readFrontDeskHistory(studioId: string, limit = 10): Promise<FrontDeskHistoryEntry[] | null> {
  const { data, error } = await createAdminClient()
    .from("admin_action_events")
    .select("created_at, actor_email, target_type, target_id, action, metadata")
    .eq("studio_id", studioId)
    .eq("outcome", "succeeded")
    .in("target_type", ["front_desk", "front_desk_seats", "platform_rollout"])
    .order("created_at", { ascending: false })
    .limit(limit * 6);
  if (error || !Array.isArray(data)) return null;
  return summarizeFrontDeskHistory(data as FrontDeskAuditRow[], limit);
}
