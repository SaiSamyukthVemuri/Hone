export function sterileItemAnchor(itemId: string): string {
  return `sterile-item-${itemId}`;
}

// Security: the id is a URL parameter; tenancy is enforced by RLS and the studio filter.
export function sterileItemHref(itemId: string): string {
  return `/records?section=sterile&record=${encodeURIComponent(itemId)}#${sterileItemAnchor(itemId)}`;
}
