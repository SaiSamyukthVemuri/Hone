import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) return Response.json({ ok: false }, { status: 401 });
  if (process.env.HONE_BENCHMARKS_ENABLED !== "true") return Response.json({ status: "disabled" });

  const { data, error } = await createAdminClient().rpc("publish_monthly_benchmarks");
  if (error || !["disabled", "waiting", "sealed", "suppressed", "published"].includes(data)) {
    return Response.json({ ok: false }, { status: 503 });
  }
  return Response.json({ status: data });
}
