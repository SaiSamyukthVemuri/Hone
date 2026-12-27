"use server";

import { cookies } from "next/headers";
import { attentionCookieName, choiceCookie, overviewCookieName, parseTodayView, todayViewCookieName } from "@/lib/dashboard/dashboard-choices";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

async function remember(cookieName: (practitionerId: string) => string, value: string): Promise<void> {
  const { practitioner } = await requirePractitionerWithStudio();
  (await cookies()).set(choiceCookie(cookieName(practitioner.id), value, process.env.NODE_ENV === "production"));
}

export async function chooseTodayViewAction(view: unknown): Promise<void> {
  await remember(todayViewCookieName, parseTodayView(view));
}

export async function chooseOverviewAction(open: unknown): Promise<void> {
  await remember(overviewCookieName, open === true ? "open" : "closed");
}

export async function chooseAttentionAction(collapsed: unknown): Promise<void> {
  await remember(attentionCookieName, collapsed === true ? "collapsed" : "open");
}
