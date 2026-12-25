import Link from "next/link";

import { loadAttentionTotal } from "@/lib/insurance/attention";
import { INSURANCE_PATH } from "@/lib/insurance/words";

export async function InsuranceNotice({ studioId, timezone }: { studioId: string; timezone: string }) {
  const n = await loadAttentionTotal(studioId, timezone);
  if (n === null) return null;
  return (
    <p data-testid="insurance-notice" className="text-sm text-fg-muted">
      <Link href={INSURANCE_PATH} className="inline-flex min-h-[44px] items-center underline underline-offset-2">{n === 0 ? "Insurance: nothing needs a look" : `Insurance: ${n} ${n === 1 ? "visit needs" : "visits need"} a look`}</Link>
    </p>
  );
}
