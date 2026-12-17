export function safeInAppHref(href: unknown): string | null {
  if (typeof href !== "string") return null;
  if (!href.startsWith("/") || href.startsWith("//")) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000- \u007f]/.test(href)) return null;
  return href;
}
