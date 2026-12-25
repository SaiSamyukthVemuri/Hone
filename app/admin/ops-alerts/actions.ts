"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/admin";
import { recordOpsAlert } from "@/lib/ops/alerts";

export async function sendTestCriticalAlertAction(): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user)) {
    throw new Error("Unauthorized.");
  }

  await recordOpsAlert({
    severity: "critical",
    event: "smoke_test_critical_alert_app_path",
    message: "PR #195 app-path smoke test critical alert",
    safeDetails: {
      smoke: true,
      pr: 195,
      path: "app",
    },
  });

  revalidatePath("/admin/ops-alerts");
}
