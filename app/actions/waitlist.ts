"use server";

import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  limitWaitlistSubmit,
  RATE_LIMIT_MESSAGE,
} from "@/lib/rate-limit/public";
import { schedulePlatformLeadAlert } from "@/lib/platform-leads/alert-delivery";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type WaitlistResult = { ok: true } | { ok: false; error: string };

export async function submitWaitlistEntry(
  email: string,
): Promise<WaitlistResult> {
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_RE.test(normalized)) {
    return { ok: false, error: "That doesn't look like a valid email." };
  }

  const rate = await limitWaitlistSubmit({
    headers: await headers(),
    email: normalized,
  });
  if (!rate.allowed) {
    return { ok: false, error: RATE_LIMIT_MESSAGE };
  }

  let data: unknown = null;
  let error: unknown = null;
  try {
    const admin = createAdminClient();
    ({ data, error } = await admin.rpc("record_platform_early_access_signup", {
      p_email: normalized,
    }));
  } catch {
    error = true;
  }
  const saved = (Array.isArray(data) ? data[0] : null) as
    | { result: string; alert_id: string | null }
    | null;

  if (error || !saved) {
    return { ok: false, error: "Something went wrong. Try again in a moment." };
  }
  if (saved.result === "duplicate") {
    return { ok: true };
  }
  if (saved.result !== "recorded" || !saved.alert_id) {
    return { ok: false, error: "Something went wrong. Try again in a moment." };
  }

  const alertId = saved.alert_id;
  void schedulePlatformLeadAlert(alertId);
  return { ok: true };
}
