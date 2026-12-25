"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import type { PlaceChoice } from "@/lib/admin/business/places";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { ITEM, Menu } from "./filters";

export function PlaceFilter({ places, here }: { places: PlaceChoice[]; here: PlaceChoice | null }) {
  const pathname = usePathname();
  const search = useSearchParams();
  if (places.length === 0) return null;
  const href = (place: string | null) => {
    const q = new URLSearchParams([...(search ?? [])].filter(([name]) => name !== "place"));
    if (place) q.set("place", place);
    return q.size > 0 ? `${pathname}?${q}` : pathname;
  };
  const row = (key: string | null, name: string, inside: boolean) => (
    <li key={key ?? ""}><Link href={href(key)} aria-current={(here?.key ?? null) === key ? "true" : undefined} className={cx(ITEM, inside && "pl-6", (here?.key ?? null) === key && "font-bold")}>{name}</Link></li>
  );
  return (
    <Menu name="Place" label={here?.name ?? "All places"} trigger={cx("inline-flex min-h-[44px] items-center gap-2 rounded-sm text-sm font-bold text-success-fg hover:underline sm:min-h-8", FOCUS_RING)}>
      <ul className="max-h-80 overflow-y-auto">{row(null, "All places", false)}{places.map((p) => row(p.key, p.name, !p.country))}</ul>
    </Menu>
  );
}
