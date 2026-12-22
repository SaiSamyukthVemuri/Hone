import type { Studio } from "@/lib/types/database";

export type SettingsRole = "owner" | "practitioner";

export type SettingsNavGroup = "setup" | "personal" | "studio";

export type SettingsNavChild = {
  id: string;
  label: string;
  href: string;
  partOf?: { id: string; label: string };
  roles?: ReadonlyArray<SettingsRole>;
  visibleWhen?: (ctx: SettingsNavContext) => boolean | Promise<boolean>;
};

export type SettingsNavChildItem = Pick<SettingsNavChild, "id" | "label" | "href" | "partOf">;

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
  const visible: SettingsNavEntry[] = [];
  const hiddenFlat: SettingsNavEntry[] = [];
  for (const entry of entries) {
    if (!entry.roles.includes(ctx.role)) continue;
    if (entry.visibleWhen) {
      let ok = false;
      try {
        ok = await entry.visibleWhen(ctx);
      } catch {
        ok = false;
      }
      if (!ok) {
        if (!entry.children && entry.reachableWhenHidden !== false) hiddenFlat.push(entry);
        continue;
      }
    }
    visible.push(entry);
  }
  const groupRank = (g: SettingsNavGroup) => SETTINGS_NAV_GROUP_ORDER.indexOf(g);
  const ordered = visible
    .map((entry, index) => ({ entry, index }))
    .sort(
      (a, b) =>
        groupRank(a.entry.group) - groupRank(b.entry.group) ||
        a.entry.order - b.entry.order ||
        a.index - b.index,
    )
    .map(({ entry }) => entry);
  const items: SettingsNavItem[] = [];
  for (const entry of ordered) {
    if (!entry.children) {
      items.push({ id: entry.id, group: entry.group, label: entry.label, href: entry.href, base: entry.href, children: [] });
      continue;
    }
    const children: SettingsNavChildItem[] = [];
    for (const child of entry.children) {
      if (child.roles && !child.roles.includes(ctx.role)) continue;
      if (child.visibleWhen) {
        let ok = false;
        try {
          ok = await child.visibleWhen(ctx);
        } catch {
          ok = false;
        }
        if (!ok) continue;
      }
      children.push({ id: child.id, label: child.label, href: child.href, ...(child.partOf ? { partOf: child.partOf } : {}) });
    }
    if (children.length === 0) continue;
    items.push({ id: entry.id, group: entry.group, label: entry.label, href: children[0].href, base: entry.href, children });
  }
  const reachable: SettingsNavItem[] = hiddenFlat.map((entry) => ({
    id: entry.id,
    group: entry.group,
    label: entry.label,
    href: entry.href,
    base: entry.href,
    children: [],
  }));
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
