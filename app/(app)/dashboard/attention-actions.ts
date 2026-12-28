"use server";

import { timed } from "@/lib/observability/perf-timing";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { dashboardDismissalsEnabled } from "@/lib/dashboard/dismissals-gate";
import { loadUnpaidAttention } from "@/lib/dashboard/unpaid-attention";
import { dismissalTokenOf } from "@/lib/dashboard/unpaid-dismissal";
import { dashboardUnpaidEnabled } from "@/lib/dashboard/unpaid-gate";

export type AttentionActionResult = { ok: true } | { ok: false; code: "refused" | "invalid_item" | "unavailable" };

const SHAPE = /^[A-Za-z0-9:_.-]{1,200}$/;

const UNPAID_KEY = /^unpaid:(.+)$/;

async function ownerStudio(): Promise<{ id: string; timezone: string } | null> {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  return practitioner.role === "owner" ? { id: studio.id, timezone: studio.timezone } : null;
}

// Security: the browser is never told what is owed, so the owed amount this dismissal remembers is read here.
async function liveUnpaidToken(
  studio: { id: string; timezone: string },
  appointmentId: string,
): Promise<{ ok: true; token: string } | { ok: false; code: "invalid_item" | "unavailable" }> {
  if (!dashboardUnpaidEnabled()) return { ok: false, code: "unavailable" };
  const read = await loadUnpaidAttention({
    studioId: studio.id,
    studioTimezone: studio.timezone,
    viewerIsOwner: true,
    now: new Date(),
    windowDays: null,
    appointmentId,
  }).catch((): { ok: false } => ({ ok: false }));
  if (!read.ok) return { ok: false, code: "unavailable" };
  const token = dismissalTokenOf(read.items.find((i) => i.appointmentId === appointmentId));
  return token ? { ok: true, token } : { ok: false, code: "invalid_item" };
}

function asResult(data: unknown, error: unknown): AttentionActionResult {
  if (error || typeof data !== "object" || data === null) return { ok: false, code: "unavailable" };
  const d = data as { ok?: unknown; code?: unknown };
  if (d.ok === true) return { ok: true };
  return { ok: false, code: d.code === "refused" ? "refused" : d.code === "invalid_item" ? "invalid_item" : "unavailable" };
}

export async function dismissAttentionAction(itemKey: unknown, instanceToken: unknown): Promise<AttentionActionResult> {
  if (!dashboardDismissalsEnabled()) return { ok: false, code: "unavailable" };
  const studio = await ownerStudio();
  if (!studio) return { ok: false, code: "refused" };
  if (typeof itemKey !== "string" || typeof instanceToken !== "string" || !SHAPE.test(itemKey) || !SHAPE.test(instanceToken)) {
    return { ok: false, code: "invalid_item" };
  }
  const unpaidAppointmentId = UNPAID_KEY.exec(itemKey)?.[1];
  const unpaid = unpaidAppointmentId ? await liveUnpaidToken(studio, unpaidAppointmentId) : null;
  if (unpaid && !unpaid.ok) return unpaid;
  const supabase = await createClient();
  const result = await timed("dashboard.dismiss-confirmation", async () => {
    const { data, error } = await supabase.rpc("dismiss_attention_item", {
      p_studio: studio.id,
      p_item_key: itemKey,
      p_instance_token: unpaid ? unpaid.token : instanceToken,
    });
    return asResult(data, error);
  });
  if (result.ok) revalidatePath("/dashboard");
  return result;
}

export async function restoreAttentionAction(itemKey: unknown): Promise<AttentionActionResult> {
  if (!dashboardDismissalsEnabled()) return { ok: false, code: "unavailable" };
  const studio = await ownerStudio();
  if (!studio) return { ok: false, code: "refused" };
  if (typeof itemKey !== "string" || !SHAPE.test(itemKey)) return { ok: false, code: "invalid_item" };
  const supabase = await createClient();
  const result = await timed("dashboard.restore-confirmation", async () => {
    const { data, error } = await supabase.rpc("restore_attention_item", { p_studio: studio.id, p_item_key: itemKey });
    return asResult(data, error);
  });
  if (result.ok) revalidatePath("/dashboard");
  return result;
}
