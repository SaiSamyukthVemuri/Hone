"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { setSelectedStudioId } from "@/lib/supabase/selected-studio";

export async function signOutFromGate() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}

export async function switchStudioAction(formData: FormData): Promise<void> {
  const studioId = formData.get("studio_id");
  if (typeof studioId !== "string" || studioId.length === 0) {
    redirect("/no-access?reason=multiple-studios");
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login");
  }

  const { data: membership } = await supabase
    .from("practitioners")
    .select("id")
    .eq("user_id", user.id)
    .eq("studio_id", studioId)
    .eq("active", true)
    .maybeSingle();

  if (!membership) {
    redirect("/no-access?reason=multiple-studios");
  }

  await setSelectedStudioId(studioId as string);
  redirect("/dashboard");
}
