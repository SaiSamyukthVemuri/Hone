import Link from "next/link";

import { segmentClass, SEGMENT_TRACK } from "@/components/ui/segmented-control";

const TABS = [["", "Upcoming"], ["/claims", "Claims"], ["/month-end", "Month end"], ["/report", "Report"]] as const;
export type InsuranceTab = (typeof TABS)[number][0];
export function InsuranceNav({ now }: { now: InsuranceTab }) {
  return (
    <nav aria-label="Insurance" className={SEGMENT_TRACK} data-print-hide>
      {TABS.map(([path, label]) => <Link key={path} href={`/insurance${path}`} aria-current={path === now ? "page" : undefined} className={segmentClass(path === now)}>{label}</Link>)}
    </nav>
  );
}
