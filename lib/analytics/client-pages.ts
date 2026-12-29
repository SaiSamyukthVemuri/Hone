import { TOKEN_ROUTE_PREFIXES } from "@/lib/security/token-routes";

const CLIENT_PAGES = ["/book", "/portal", ...TOKEN_ROUTE_PREFIXES];

export function isClientPage(pathname: string): boolean {
  return CLIENT_PAGES.some((page) => pathname === page || pathname.startsWith(`${page}/`));
}
