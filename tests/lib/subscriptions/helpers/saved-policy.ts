import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import type { RowFilter } from "@/lib/subscriptions/policy-consent";

/** The consent rows a buyer has after the database saved them with this version. */
export function savedPolicy(version: string = POLICY_PUBLISHED_ON, kinds = ["terms", "privacy"]) {
  return {
    from: (table: string) => ({
      select: () => {
        let shown = table === "hone_checkout_consents" ? kinds : [];
        const rows: RowFilter & { maybeSingle: () => Promise<{ data: null; error: null }> } = {
          eq: (column, value) => {
            if (column === "text_version" && value !== version) shown = [];
            return rows;
          },
          is: () => rows,
          maybeSingle: async () => ({ data: null, error: null }),
          then: (done, failed) => Promise.resolve({ data: shown.map((kind) => ({ kind })), error: null }).then(done, failed),
        };
        return rows;
      },
    }),
  };
}
