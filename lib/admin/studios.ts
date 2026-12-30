import "server-only";
import { cache } from "react";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { studioClass, type StudioClass } from "@/lib/commercial/agreement";
import type { PlanKey } from "@/lib/subscriptions/plans";
import { loadStudioClasses } from "@/lib/commercial/server";
import { fetchAllRows } from "@/lib/export/paginate";
import { dbErrorCode } from "@/lib/logging/error-class";
import { hasLivePendingInvitation } from "@/lib/studios/owner-invite-conflict";
import { ownerInviteStatus, type OwnerInviteRow, type OwnerInviteStatus } from "@/lib/studios/owner-invite-status";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { readStudioFacts, readSubscriptions, type StudioSubscription } from "./console-reads";
import { studioLifecycle, type Lifecycle } from "./lifecycle";

export type StudioRecord = {
  id: string;
  name: string;
  slug: string | null;
  ownerName: string | null;
  ownerEmail: string;
  createdAt: string;
  joined: boolean;
  invite: OwnerInviteStatus;
  invitedUntil: string | null;
  invitationEndedAt: string | null;
  missing: string[];
  kind: StudioClass;
  plan: PlanKey | null;
  subscription: StudioSubscription | null | "unknown";
  lifecycle: Lifecycle;
  lastActivityAt: string | null | "unknown";
  country: string | null;
  region: string | null;
};
export type StudioRecords = { studios: StudioRecord[]; unread: string[] };

type StudioRow = {
  id: string; name: string; slug: string | null; owner_email: string; created_at: string;
  practitioners: { display_name: string; role: string; active: boolean }[] | null;
  services: { count: number }[] | null;
  studio_availability_default: { count: number }[] | null;
};
type InviteRow = OwnerInviteRow & { id: string; studio_id: string };

type ClosureRow = { id: string; studio_id: string; kind: "suspended" | "archived"; started_at: string };
type PlaceRow = { studio_id: string; business_country: string | null; region: string | null };
async function known<Row extends { studio_id: string }>(ask: Promise<{ data: Row[] | null; error: unknown }>, read: string): Promise<Map<string, Row> | null> {
  let reason: unknown;
  try {
    const { data, error } = await ask;
    if (data && !error) return new Map(data.map((row) => [row.studio_id, row]));
    reason = error;
  } catch (error) {
    reason = error;
  }
  console.error(JSON.stringify({ event: "admin_console_read_failed", read, reason: dbErrorCode(reason), timestamp: new Date().toISOString() }));
  return null;
}

function must<T>(result: { data: T[] | null; error: unknown }): T[] {
  if (result.error || !result.data) throw new Error(`db_error:${dbErrorCode(result.error)}`);
  return result.data;
}

const latest = (rows: InviteRow[]) => rows.map((row) => row.expires_at ?? null).filter((at) => at !== null).sort().at(-1) ?? null;

// Constraint: studios and invitations throw when unread; other facts are named in `unread`.
export const loadStudios = cache(async (): Promise<StudioRecords> => {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const [studioRows, inviteRows, classOf, subscriptions, facts, closures, places] = await Promise.all([
    fetchAllRows<StudioRow>(async (from, to) => await admin.from("studios")
      .select("id, name, slug, owner_email, created_at, practitioners(display_name, role, active), services(count), studio_availability_default(count)")
      .order("id").range(from, to), { rowKey: (row) => row.id }).then(must),
    fetchAllRows<InviteRow>(async (from, to) => await admin.from("pending_invitations").select("id, studio_id, status, expires_at")
      .eq("role", "owner").order("id").range(from, to), { rowKey: (row) => row.id }).then(must),
    loadStudioClasses(),
    readSubscriptions(admin),
    readStudioFacts(admin),
    known(fetchAllRows<ClosureRow>(async (from, to) => await admin.from("hone_studio_closures").select("id, studio_id, kind, started_at").is("ended_at", null)
      .order("id").range(from, to), { rowKey: (row) => row.id }), "hone_studio_closures"),
    known(fetchAllRows<PlaceRow>(async (from, to) => await admin.from("hone_studio_accounts").select("studio_id, business_country, region")
      .order("studio_id").range(from, to), { rowKey: (row) => row.studio_id }), "hone_studio_accounts"),
  ]);
  const now = new Date();
  const invites = Map.groupBy(inviteRows, (row) => row.studio_id);
  const paid = subscriptions && new Map(subscriptions.map((row) => [row.studioId, row]));
  const studios = studioRows.map((s): StudioRecord => {
    const team = s.practitioners ?? [];
    const joined = team.length > 0;
    const owner = team.find((p) => p.role === "owner" && p.active) ?? null;
    const own = invites.get(s.id) ?? [];
    const pending = own.filter((row) => row.status === "pending");
    const invited = !joined && hasLivePendingInvitation(pending, now);
    const invite = ownerInviteStatus(own, now, joined);
    const kind = classOf ? classOf(s.id) : studioClass(null);
    const subscription = paid ? paid.get(s.id) ?? null : "unknown";
    const fact = facts?.get(s.id) ?? null;
    const closure = closures?.get(s.id);
    return {
      id: s.id, name: s.name, slug: s.slug, ownerName: owner?.display_name ?? null, ownerEmail: s.owner_email, createdAt: s.created_at, joined, invite,
      invitedUntil: invited ? latest(pending) : null,
      invitationEndedAt: invite === "expired" ? latest(pending) : null,
      missing: [
        ...(joined && !owner ? ["active owner"] : []),
        ...((s.services?.[0]?.count ?? 0) === 0 ? ["services"] : []),
        ...((s.studio_availability_default?.[0]?.count ?? 0) === 0 ? ["opening hours"] : []),
      ],
      kind, plan: kind.plan ?? (subscription && subscription !== "unknown" && !subscription.canceledAt ? subscription.plan : null), subscription, lifecycle: studioLifecycle({ closed: closures ? closure && { kind: closure.kind, at: closure.started_at } : "unknown", ownerJoined: joined, invited, kind: kind.key, facts: fact, subscription }, now.getTime()),
      lastActivityAt: fact ? fact.lastActivityAt : "unknown", country: places?.get(s.id)?.business_country ?? null, region: places?.get(s.id)?.region ?? null,
    };
  });
  return { studios, unread: [...(classOf ? [] : ["plans"]), ...(paid ? [] : ["subscriptions"]), ...(facts ? [] : ["last work and the end of access"]), ...(closures ? [] : ["suspensions"]), ...(places ? [] : ["locations"])] };
});
