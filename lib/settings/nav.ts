import type { Studio } from "@/lib/types/database";

export type SettingsRole = "owner" | "practitioner";

export type SettingsNavGroup = "setup" | "personal" | "studio";

export type SettingsNavChild = {
  id: string;
  label: string;
  href: string;
  roles?: ReadonlyArray<SettingsRole>;
  visibleWhen?: (ctx: SettingsNavContext) => boolean | Promise<boolean>;
};

export type SettingsNavChildItem = Pick<SettingsNavChild, "id" | "label" | "href">;

export type SettingsNavContext = {
  role: SettingsRole;
  studio: Studio;
};

export type SettingsNavEntry = {
  id: string;
  group: SettingsNavGroup;
  label: string;
  href: string;
  children?: ReadonlyArray<SettingsNavChild>;
  roles: ReadonlyArray<SettingsRole>;
  visibleWhen?: (ctx: SettingsNavContext) => boolean | Promise<boolean>;
  reachableWhenHidden?: boolean;
  order: number;
};

export type SettingsNavItem = {
  id: string;
  group: SettingsNavGroup;
  label: string;
  href: string;
  base: string;
  children: ReadonlyArray<SettingsNavChildItem>;
};

export const SETTINGS_NAV_GROUP_LABEL: Readonly<Record<SettingsNavGroup, string | null>> = {
  setup: null,
  personal: "Personal",
  studio: "Studio",
};

export const SETTINGS_NAV_GROUP_ORDER: ReadonlyArray<SettingsNavGroup> = [
  "setup",
  "personal",
  "studio",
];

export async function resolveSettingsNav(
  entries: ReadonlyArray<SettingsNavEntry>,
  ctx: SettingsNavContext,
): Promise<SettingsNavItem[]> {
  return (await resolveSettingsNavWithReachable(entries, ctx)).items;
}

export async function resolveSettingsNavWithReachable(
  entries: ReadonlyArray<SettingsNavEntry>,
  ctx: SettingsNavContext,
): Promise<{ items: SettingsNavItem[]; reachable: SettingsNavItem[] }> {
  async function isVisible(link: SettingsNavEntry | SettingsNavChild) {
    try {
      return !link.visibleWhen || await link.visibleWhen(ctx);
    } catch {
      return false;
    }
  }

  const eligible = entries.filter((entry) => entry.roles.includes(ctx.role));
  const resolved = await Promise.all(eligible.map(async (entry) => {
    const visible = await isVisible(entry);
    const children = visible && entry.children ? entry.children : [];
    const links = await Promise.all(children.map(async (child) => {
      if (child.roles && !child.roles.includes(ctx.role)) return null;
      if (!(await isVisible(child))) return null;
      return { id: child.id, label: child.label, href: child.href };
    }));
    const shown = links.filter((child) => child !== null);
    const item: SettingsNavItem = {
      id: entry.id,
      group: entry.group,
      label: entry.label,
      href: shown[0]?.href ?? entry.href,
      base: entry.href,
      children: shown,
    };
    return { entry, visible, item };
  }));

  const groupRank = (g: SettingsNavGroup) => SETTINGS_NAV_GROUP_ORDER.indexOf(g);
  const items = resolved
    .filter(({ entry, visible, item }) => visible && (!entry.children || item.children.length > 0))
    .sort((a, b) => groupRank(a.entry.group) - groupRank(b.entry.group) || a.entry.order - b.entry.order)
    .map(({ item }) => item);
  const reachable = resolved
    .filter(({ entry, visible }) => !visible && !entry.children && entry.reachableWhenHidden !== false)
    .map(({ item }) => item);
  return { items, reachable };
}

export function isRailLinkClick(target: { closest?: (selector: string) => unknown } | null): boolean {
  return Boolean(target?.closest?.("a[href]"));
}

export function activeSettingsLocation<
  T extends { href: string; base: string; children: ReadonlyArray<{ href: string }> },
>(
  items: ReadonlyArray<T>,
  pathname: string,
): { item: T; child: T["children"][number] | null } | null {
  type C = T["children"][number];
  type Candidate = { item: T; child: C | null; href: string };
  const candidates: Candidate[] = [];
  for (const item of items) {
    if (item.children.length === 0) candidates.push({ item, child: null, href: item.href });
    for (const child of item.children) candidates.push({ item, child, href: child.href });
  }
  const exact = candidates.find((c) => c.href === pathname);
  if (exact) return { item: exact.item, child: exact.child };
  const prefixed = candidates
    .filter((c) => pathname.startsWith(`${c.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
  if (prefixed) return { item: prefixed.item, child: prefixed.child };
  const owner = items
    .filter((i) => pathname === i.base || pathname.startsWith(`${i.base}/`))
    .sort((a, b) => b.base.length - a.base.length)[0];
  return owner ? { item: owner, child: null } : null;
}

export function currentSettingsRailId<
  T extends { id: string; href: string; base: string; children: ReadonlyArray<{ id: string; href: string }> },
>(items: ReadonlyArray<T>, pathname: string): string | null {
  const location = activeSettingsLocation(items, pathname);
  if (!location) return null;
  if (location.child) return location.child.id;
  return location.item.children.length === 0 ? location.item.id : null;
}
