const DARK_QUERY = "@media (prefers-color-scheme: dark)";

export function darkPreviewHtml(html: string): string {
  return html.split(DARK_QUERY).join("@media all");
}
