import "server-only";
import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { readSelectedStudioId } from "@/lib/supabase/selected-studio";
import { isDeskEnabled } from "@/lib/desk/flag";
import { resolveDeskMembership, type ReceptionistRow } from "@/lib/desk/membership";
import { loadMySuspendedStudios } from "@/lib/admin/studio-suspension";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { comparePageStudio } from "@/lib/studio/page-studio";
import { readPageStudioStamp } from "@/lib/studio/page-studio-stamp";

export type DeskIdentity = { studioId: string; receptionistId: string; displayName: string };

type DeskRows = { kind: "anonymous" } | { kind: "authenticated"; rows: ReceptionistRow[] };

const loadDeskRows = cache(async (): Promise<DeskRows> => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { kind: "anonymous" };
  const { data, error } = await supabase.from("studio_receptionists").select("id, studio_id, display_name").eq("user_id", user.id).eq("active", true);
  if (error) throw new Error("Failed to load receptionist membership");
  const suspended = new Set((await loadMySuspendedStudios(supabase)).map((s) => s.studioId));
  const rows = [...((data ?? []) as ReceptionistRow[])].filter((r) => !suspended.has(r.studio_id)).sort((a, b) => (a.studio_id < b.studio_id ? -1 : a.studio_id > b.studio_id ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { kind: "authenticated", rows };
});

export async function requireReceptionistWithStudio(options?: { pageStudioId?: string | null }): Promise<DeskIdentity> {
  if (!isDeskEnabled()) notFound();
  const identity = await loadDeskRows();
  if (identity.kind === "anonymous") redirect("/login");
  const membership = resolveDeskMembership(identity.rows, await readSelectedStudioId());
  if (membership.kind === "none") redirect("/no-access");
  if (membership.kind === "choose") redirect("/desk/choose");
  // Security: HON-185 refuses a desk tab rendered for another studio than the session now selects.
  const stamp = options && "pageStudioId" in options ? options.pageStudioId ?? null : await readPageStudioStamp();
  if (!comparePageStudio(stamp, membership.value.studioId).ok) {
    throw new IdentityRefusalError("studio-switched", "The desk was opened for a different studio than the one now selected.");
  }
  return membership.value;
}

export async function requireReceptionistChoice(): Promise<ReceptionistRow[]> {
  if (!isDeskEnabled()) notFound();
  const identity = await loadDeskRows();
  if (identity.kind === "anonymous") redirect("/login");
  if (identity.rows.length === 0) redirect("/no-access");
  if (identity.rows.length === 1) redirect("/desk");
  return identity.rows;
}
