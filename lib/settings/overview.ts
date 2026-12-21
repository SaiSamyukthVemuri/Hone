import "server-only";

import {
  NAV_ENTRIES,
  isNavEntryVisible,
  type NavEntry,
  type NavSearchContext,
} from "@/lib/search/navigation-registry";
import type { SettingsNavChildItem, SettingsNavItem } from "./nav";

const categories = [
  { name: "Getting started", ids: ["getting-started"] },
  { name: "Booking & availability", ids: ["booking-link", "availability", "booking-window", "studio-client-self-service", "waitlist"] },
  { name: "Messages", ids: ["messages-overview", "studio-email", "integrations-sms", "studio-email-templates"] },
  { name: "Payments & fees", ids: ["payments-setup", "payments-country", "payments-taxes", "payments-card-on-file", "payments-fees"] },
  { name: "Client forms & care", ids: ["studio-client-portal", "consent", "forms-intake-preview", "forms-postcare", "forms-cancellation-policy"] },
  { name: "Studio & team", ids: ["studio-details", "team", "subscription", "calendar-display", "launch"] },
  { name: "Services & machines", ids: ["services", "machines"] },
  { name: "Connections & data", ids: ["integrations-google", "integrations-marketing", "import", "data"] },
  { name: "My profile", ids: ["profile-details", "settings-calendar-feed", "settings-google-calendar-own"] },
];

type OverviewDestination = { label: string; href: string; keywords: string };

export type OverviewSection = {
  name: string;
  links: (OverviewDestination & { controls?: OverviewDestination[] })[];
};

function searchVocabulary(entry: NavEntry) {
  return [entry.title, entry.description, ...entry.keywords].join(" ");
}

export function buildSettingsOverview(
  items: readonly SettingsNavItem[],
  context: NavSearchContext,
): OverviewSection[] {
  const leaves: SettingsNavChildItem[] = items.flatMap((item) =>
    item.children.length ? [...item.children] : [{ id: item.id, label: item.label, href: item.href }],
  );
  const visiblePaths = new Set(leaves.map((leaf) => leaf.href));
  const entries = NAV_ENTRIES.filter((entry) =>
    entry.category === "Settings" &&
    visiblePaths.has(entry.href.split("#")[0]) &&
    isNavEntryVisible(entry, context),
  );
  for (const entry of entries) {
    if (entry.id === "settings-calendar-feed" || entry.id === "settings-google-calendar-own") {
      leaves.push({ id: entry.id, label: entry.title, href: entry.href });
    }
  }

  const vocabularyAt = (href: string) => entries.filter((entry) => entry.href === href).map(searchVocabulary).join(" ");
  const byHref = new Set(leaves.map((leaf) => leaf.href));
  const byId = new Map(leaves.map((leaf) => [leaf.id, leaf]));
  const parts = leaves.filter((leaf) => leaf.partOf && byId.has(leaf.partOf.id));
  for (const part of parts) byId.delete(part.id);
  const categoriesWithFallback = [...categories, { name: "Other settings", ids: leaves.map((leaf) => leaf.id) }];
  const result: OverviewSection[] = [];
  for (const { name, ids } of categoriesWithFallback) {
    const links: OverviewSection["links"] = [];
    for (const id of ids) {
      const leaf = byId.get(id);
      if (!leaf) continue;
      const keywords = vocabularyAt(leaf.href);
      const ownParts = parts
        .filter((part) => part.partOf?.id === leaf.id)
        .map((part) => ({ label: part.partOf?.label ?? part.label, href: part.href, keywords: vocabularyAt(part.href) }));
      const controls = entries
        .filter((entry) => entry.href.startsWith(leaf.href + "#") && !byHref.has(entry.href))
        .map((entry) => ({ label: entry.title, href: entry.href, keywords: searchVocabulary(entry) }));
      links.push({ label: leaf.label, href: leaf.href, keywords, controls: [...ownParts, ...controls] });
      byId.delete(id);
    }
    if (links.length) result.push({ name, links });
  }
  return result;
}
