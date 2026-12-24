import type { TodayView } from "@/lib/dashboard/today-list";

const YEAR_SECONDS = 60 * 60 * 24 * 365;

// Constraint: a practitioner row belongs to one studio, so its id stands for the person in that studio.
export function todayViewCookieName(practitionerId: string): string {
  return `hone_today_view_${practitionerId}`;
}

export function overviewCookieName(practitionerId: string): string {
  return `hone_overview_${practitionerId}`;
}

export function attentionCookieName(practitionerId: string): string {
  return `hone_attention_${practitionerId}`;
}

export function parseTodayView(value: unknown): TodayView {
  return value === "detailed" ? "detailed" : "compact";
}

export function parseOverviewOpen(value: string | undefined): boolean {
  return value === "open";
}

export function parseAttentionCollapsed(value: string | undefined): boolean {
  return value === "collapsed";
}

// Constraint: only the server sets it, because Safari drops a cookie written by a page after seven days.
export function choiceCookie(name: string, value: string, secure: boolean) {
  return { name, value, path: "/dashboard", maxAge: YEAR_SECONDS, sameSite: "lax", httpOnly: true, secure } as const;
}
