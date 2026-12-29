"use server";

import { SUBMISSION_REQUIRED, SUBMISSION_CONFLICT } from "@/lib/actions/submission";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  limitDemoRequestSubmit,
  RATE_LIMIT_MESSAGE,
} from "@/lib/rate-limit/public";
import { CONTACT_EMAIL } from "@/lib/marketing/content";
import { schedulePlatformLeadAlert } from "@/lib/platform-leads/alert-delivery";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const PRACTICE_TYPES = ["electrolysis", "laser", "both"] as const;
const PRACTITIONER_COUNTS = ["1", "2-5", "5+"] as const;

type PracticeType = (typeof PRACTICE_TYPES)[number];
type PractitionerCount = (typeof PRACTITIONER_COUNTS)[number];

export type DemoPayload = {
  submissionId?: string;
  name: string;
  email: string;
  practice_name: string;
  location: string;
  practice_type: PracticeType | "";
  practitioner_count: PractitionerCount | "";
  current_tool: string;
  notes: string;
};

export type DemoResult = { ok: true } | { ok: false; error: string };

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function checkEnum<T extends string>(
  value: string,
  allowed: ReadonlyArray<T>,
): T | null {
  return (allowed as ReadonlyArray<string>).includes(value)
    ? (value as T)
    : null;
}

export async function submitDemoRequest(
  payload: DemoPayload,
): Promise<DemoResult> {
  const name = payload.name.trim();
  if (!name) return { ok: false, error: "Enter your name." };

  const email = payload.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    return { ok: false, error: "Enter an email address we can reply to." };
  }

  const rate = await limitDemoRequestSubmit({
    headers: await headers(),
    email,
  });
  if (!rate.allowed) {
    return { ok: false, error: RATE_LIMIT_MESSAGE };
  }

  if (typeof payload.submissionId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.submissionId)) {
    return SUBMISSION_REQUIRED;
  }
  let data: unknown = null;
  let error: unknown = null;
  try {
    const admin = createAdminClient();
    ({ data, error } = await admin.rpc("record_platform_demo_request", {
      p_request_id: payload.submissionId,
      p_name: name,
      p_email: email,
      p_practice_name: emptyToNull(payload.practice_name),
      p_location: emptyToNull(payload.location),
      p_practice_type: checkEnum(payload.practice_type, PRACTICE_TYPES),
      p_practitioner_count: checkEnum(
        payload.practitioner_count,
        PRACTITIONER_COUNTS,
      ),
      p_current_tool: emptyToNull(payload.current_tool),
      p_notes: emptyToNull(payload.notes),
    }));
  } catch {
    error = true;
  }
  const saved = (Array.isArray(data) ? data[0] : null) as
    | { result: string; alert_id: string | null }
    | null;

  if ((error as { code?: string } | null)?.code === "HN409") return SUBMISSION_CONFLICT;
  if (!error && saved?.result === "duplicate") return { ok: true };
  if (error || saved?.result !== "recorded" || !saved.alert_id) {
    return {
      ok: false,
      error: `Your request didn't send. Try again in a moment, or email ${CONTACT_EMAIL}.`,
    };
  }

  const alertId = saved.alert_id;
  schedulePlatformLeadAlert(alertId);
  return { ok: true };
}
