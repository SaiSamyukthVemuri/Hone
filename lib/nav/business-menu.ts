export const BUSINESS_MENU_LABEL = "Business";

export const BUSINESS_MENU_ITEMS = [
  { href: "/financials/overview", label: "Overview", testId: "nav-business-overview", match: "section" },
  { href: "/financials", label: "Financials", testId: "nav-business-financials", match: "exact" },
  { href: "/financials/statement", label: "Statements", testId: "nav-business-statement", match: "section" },
  { href: "/financials/analytics", label: "Analytics", testId: "nav-business-analytics", match: "section" },
  { href: "/financials/books", label: "Books", testId: "nav-business-books", match: "section" },
] as const;

export const COMMISSIONS_MENU_ITEM = { href: "/financials/commissions", label: "Commissions", testId: "nav-business-commissions", match: "section" } as const;

export const OUTSTANDING_MENU_ITEM = { href: "/financials/outstanding", label: "Outstanding balances", testId: "nav-business-outstanding", match: "section" } as const;

export type CommissionLink = "studio" | "own" | null;
export const MY_EARNINGS_ITEM = { href: "/earnings", label: "My earnings" } as const;

export const INSURANCE_MENU_ITEM = { href: "/insurance", label: "Insurance", testId: "nav-business-insurance", match: "section" } as const;

export const businessMenuItems = (commissions: boolean, showOutstanding = false, insurance = false) =>
  [...BUSINESS_MENU_ITEMS, ...(showOutstanding ? [OUTSTANDING_MENU_ITEM] : []), ...(commissions ? [COMMISSIONS_MENU_ITEM] : []), ...(insurance ? [INSURANCE_MENU_ITEM] : [])];

export function isBusinessPath(pathname: string | null): boolean {
  if (!pathname) return false;
  const p = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return p === "/dashboard/capacity" || p.startsWith("/dashboard/capacity/") || businessMenuItems(true, true).some((i) => p === i.href || (i.match === "section" && p.startsWith(`${i.href}/`)));
}
