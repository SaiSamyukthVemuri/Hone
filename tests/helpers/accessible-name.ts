export function accessibleName(el: Element): string {
  const ids = el.getAttribute("aria-labelledby")?.split(" ").filter(Boolean) ?? [];
  if (ids.length > 0) return ids.map((id) => el.ownerDocument.getElementById(id)?.textContent ?? "").join(" ");
  return el.getAttribute("aria-label") ?? el.textContent ?? "";
}
