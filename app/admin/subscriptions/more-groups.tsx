"use client";

import Link from "next/link";
import { ITEM, Menu } from "@/components/admin/filters";
import { TAB, type TabItem } from "@/components/admin/kit";
import { FOCUS_RING, cx } from "@/components/ui/control-base";

export function MoreGroups({ tabs }: { tabs: TabItem[] }) {
  const here = tabs.find((tab) => tab.here);
  if (tabs.length === 0) return null;
  return (
    <Menu name="More" label={here ? <>{here.label}<span>{here.count}</span></> : "More"} trigger={cx(TAB, FOCUS_RING, here ? "border-fg pr-3 font-bold" : "border-transparent text-fg-muted")}>
      <ul>{tabs.map((tab) => <li key={tab.key}><Link href={tab.href} aria-current={tab.here ? "true" : undefined} className={cx(ITEM, "justify-between text-fg", tab.here && "font-bold")}>{tab.label}<span className="admin-mono">{tab.count}</span></Link></li>)}</ul>
    </Menu>
  );
}
