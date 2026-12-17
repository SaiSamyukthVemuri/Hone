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
  redirect(typeof studio === "string" && studio.length > 0
    ? `/portal/login?studio=${encodeURIComponent(studio)}`
    : "/portal/login");
}
