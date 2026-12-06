"use server";

import { redirect } from "next/navigation";
import { parsePlanKey } from "@/lib/subscriptions/plans";
import { createClient } from "@/lib/supabase/server";
import { setSelectedStudioId } from "@/lib/supabase/selected-studio";

// Sam (6 Dec): an existing owner who chose a plan picks what happens next. This opens the studio they OWN (an active
// owner row of their own, read under RLS) and either shows its dashboard or carries the chosen plan into the
// subscription change flow, where nothing changes until they confirm, or opens that studio's subscription to manage it.
// Any other studio is refused without selecting it.
export async function openOwnedStudio(formData: FormData): Promise<void> {
  const studioId = formData.get("studio_id");
  const plan = parsePlanKey(formData.get("plan")?.toString());
  const next = formData.get("next");
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/login");
  const back = plan ? "/signup?plan=" + plan : "/dashboard";
  if (typeof studioId !== "string" || !studioId) redirect(back);
  const { data: owner, error } = await db
    .from("practitioners")
    .select("id")
    .eq("user_id", user.id)
    .eq("studio_id", studioId)
    .eq("role", "owner")
    .eq("active", true)
    .maybeSingle();
  // A failed read is not ownership: back to the choice, nothing selected.
  if (error || !owner) redirect(back);
  await setSelectedStudioId(studioId);
  // "subscription" opens THIS studio's subscription (an owner of several studios manages the one they named, #1878).
  if (next === "subscription") redirect("/settings/subscription");
  redirect(next === "plan" && plan ? "/settings/subscription?plan=" + plan : "/dashboard");
}
