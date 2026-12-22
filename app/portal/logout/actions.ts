"use server";

import { redirect } from "next/navigation";
import { destroyPortalSession } from "@/lib/portal/session";

export async function portalLogoutAction(): Promise<void> {
  await destroyPortalSession();
  redirect("/portal/login");
}

export async function portalSwitchAction(formData: FormData): Promise<void> {
  await destroyPortalSession();
  const studio = formData.get("studio");
  if (typeof studio !== "string" || studio.length === 0) redirect("/portal/login");
  redirect(formData.get("next") === "book"
    ? `/book/${encodeURIComponent(studio)}`
    : `/portal/login?studio=${encodeURIComponent(studio)}`);
}
