export function calendarUsesFullWidth(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return path === "/calendar";
}

export const APP_MAIN_NORMAL = "mx-auto max-w-5xl px-5 py-8 md:px-8 md:py-10";
export const APP_MAIN_FULL = "w-full px-3 py-6 md:px-6 md:py-8";
