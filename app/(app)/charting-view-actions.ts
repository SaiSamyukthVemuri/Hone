"use server";

import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import {
  NOT_REMEMBERED_MESSAGE,
  strictChartingView,
  withChartingView,
} from "@/lib/charting/view-preference";

export type ChartingViewResult = { ok: true } | { ok: false; error: string };

export async function setChartingViewAction(view: unknown): Promise<ChartingViewResult> {
  const next = strictChartingView(view);
  if (next === null) return { ok: false, error: NOT_REMEMBERED_MESSAGE };
  try {
    await getCurrentPractitionerWithStudio();
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: NOT_REMEMBERED_MESSAGE };
    const { error } = await supabase.auth.updateUser({ data: withChartingView(user.user_metadata, next) });
    if (error) return { ok: false, error: NOT_REMEMBERED_MESSAGE };
    return { ok: true };
  } catch {
    return { ok: false, error: NOT_REMEMBERED_MESSAGE };
  }
}
