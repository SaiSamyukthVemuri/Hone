import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin-server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) return new Response(null, { status: 401 });
  const { error } = await createAdminClient().rpc("purge_abandoned_hone_signups", { p_days: 30 });
  return new Response(null, { status: error ? 503 : 204 });
}
