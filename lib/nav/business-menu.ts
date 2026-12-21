export const BUSINESS_MENU_LABEL = "Business";

export const BUSINESS_MENU_ITEMS = [
  { href: "/financials/statement", label: "Statements", testId: "nav-business-statement" },
  { href: "/financials/analytics", label: "Analytics", testId: "nav-business-analytics" },
  { href: "/financials/books", label: "Books", testId: "nav-business-books" },
] as const;

export function isBusinessPath(pathname: string | null): boolean {
  if (!pathname) return false;
  const p = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return p === "/dashboard/capacity" || p.startsWith("/dashboard/capacity/") || [...BUSINESS_MENU_ITEMS, OUTSTANDING_MENU_ITEM].some((i) => p === i.href || p.startsWith(`${i.href}/`));
}

export const OUTSTANDING_MENU_ITEM = { href: "/financials/outstanding", label: "Outstanding balances", testId: "nav-business-outstanding" } as const;
