import "server-only";
import { cookies, headers } from "next/headers";
import { PAGE_STUDIO_HEADER } from "@/lib/studio/page-studio";
import { SELECTED_STUDIO_COOKIE } from "@/lib/supabase/selected-studio";

function selectionInCookieHeader(cookieHeader: string | null): string | null {
  for (const part of (cookieHeader ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === SELECTED_STUDIO_COOKIE) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

// Constraint: only server actions are checked, and Next forwards an action redirect as a GET without Next-Action.
export async function readPageStudioStamp(): Promise<string | null> {
  try {
    const incoming = await headers();
    const stamp = incoming.get(PAGE_STUDIO_HEADER);
    if (stamp === null || !incoming.has("next-action")) return null;
    const current = (await cookies()).get(SELECTED_STUDIO_COOKIE)?.value ?? null;
    return selectionInCookieHeader(incoming.get("cookie")) === current ? stamp : null;
  } catch {
    return null;
  }
}
