import "server-only";

import { unpaidBalancesEnabled } from "@/lib/rollouts/unpaid-switch";

export function dashboardUnpaidEnabled(): boolean {
  return unpaidBalancesEnabled();
}
