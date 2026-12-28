"use server";

import { redirect } from "next/navigation";
import { parsePlanKey } from "@/lib/subscriptions/plans";
import { createClient } from "@/lib/supabase/server";
import { setSelectedStudioId } from "@/lib/supabase/selected-studio";
import { isActiveStudioOwner } from "@/lib/studio/owned-studio";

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
  if (!(await isActiveStudioOwner(db, user.id, studioId))) redirect(back);
  await setSelectedStudioId(studioId);
  if (next === "subscription") redirect("/settings/subscription");
  redirect(next === "plan" && plan ? "/settings/subscription?plan=" + plan : "/dashboard");
}
