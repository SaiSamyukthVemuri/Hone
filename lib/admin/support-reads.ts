import "server-only";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { supportOverview, type SupportOverview, type SupportQuery } from "./support-list";

export async function loadSupportOverview({ group, page }: SupportQuery): Promise<SupportOverview | null> {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  try {
    const { data, error } = await admin.rpc("hone_support_overview", { p_group: group, p_page: page });
    if (error) throw error;
    return supportOverview(data);
  } catch (reason) {
    console.error(JSON.stringify({ event: "admin_support_read_failed", code: dbErrorCode(reason), timestamp: new Date().toISOString() }));
    return null;
  }
}
