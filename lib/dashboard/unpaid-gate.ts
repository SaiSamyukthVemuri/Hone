import "server-only";

import { unpaidBalancesEnabled } from "@/lib/finance/unpaid-switch";

export function dashboardUnpaidEnabled(): boolean {
  return unpaidBalancesEnabled();
}
