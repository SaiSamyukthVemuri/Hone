import { POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import type { RowFilter } from "@/lib/subscriptions/policy-consent";

type Days = { terms: string; privacy: string };
const current = (): Days => ({ terms: POLICY_PUBLISHED_ON, privacy: PRIVACY_PUBLISHED_ON });

/** The consent rows a buyer has after the database saved them under these days. */
export function savedPolicy(days: Partial<Days> = current()) {
  return {
    from: (table: string) => ({
      select: () => {
        const data = table === "hone_checkout_consents" ? Object.entries(days).map(([kind, text_version]) => ({ kind, text_version })) : [];
        const rows: RowFilter = {
          eq: () => rows,
          is: () => rows,
          then: (done, failed) => Promise.resolve({ data, error: null }).then(done, failed),
        };
        return rows;
      },
    }),
  };
}

/** The database's answer to "which versions would you save", in front of a fake for every other command. */
export function namingPolicy<A extends unknown[], R>(rpc: (...args: A) => R, days: () => Days = current) {
  return (...args: A) => {
    if (args[0] === "current_terms_version") return Promise.resolve({ data: days().terms, error: null });
    if (args[0] === "current_privacy_version") return Promise.resolve({ data: days().privacy, error: null });
    return rpc(...args);
  };
}
