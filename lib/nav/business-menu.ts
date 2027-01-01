export const BUSINESS_MENU_LABEL = "Business";

export const BUSINESS_MENU_ITEMS = [
  { href: "/financials/overview", label: "Overview", testId: "nav-business-overview", match: "section" },
  { href: "/financials", label: "Financials", testId: "nav-business-financials", match: "exact" },
  { href: "/financials/statement", label: "Statements", testId: "nav-business-statement", match: "section" },
  { href: "/financials/analytics", label: "Analytics", testId: "nav-business-analytics", match: "section" },
  { href: "/financials/books", label: "Books", testId: "nav-business-books", match: "section" },
] as const;

export function isBusinessPath(pathname: string | null): boolean {
  if (!pathname) return false;
  const p = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return p === "/dashboard/capacity" || p.startsWith("/dashboard/capacity/") || BUSINESS_MENU_ITEMS.some((i) => p === i.href || (i.match === "section" && p.startsWith(`${i.href}/`)));
}
