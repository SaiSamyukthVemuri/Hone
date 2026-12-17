import { monitorCron } from "@/lib/ops/cron-monitor";
import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { safeLog } from "@/lib/logging/safe-log";

export const maxDuration = 60;

export async function GET(req: Request) {
  return monitorCron("sweep-note-drafts", req, async () => {
    if (!isAuthorizedCronRequest(req)) {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
    const { data, error } = await createAdminClient().rpc("sweep_client_note_drafts");
    if (error) {
      safeLog.error(JSON.stringify({ event: "note_draft_sweep_failed", timestamp: new Date().toISOString() }));
      return NextResponse.json({ ok: false }, { status: 500 });
    }
    const removed = typeof data === "number" ? data : 0;
    safeLog.info?.(JSON.stringify({ event: "note_draft_sweep", removed, timestamp: new Date().toISOString() }));
    return NextResponse.json({ ok: true, removed });
  });
}
