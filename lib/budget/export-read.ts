import { isMissingRelationError } from "@/lib/supabase/missing-relation";
import { CLIENT_BUDGET_CONTEXT_RELATION } from "./levels";

export type BudgetExportDecision =
  | { kind: "export"; rows: Array<Record<string, unknown>> }
  | { kind: "omit_not_installed" }
  | { kind: "fail"; message: string };

export type BudgetExportReadResult = {
  data: Array<Record<string, unknown>> | null;
  error: ({ message?: unknown } & Record<string, unknown>) | null;
};

export function decideBudgetExportRead(
  res: BudgetExportReadResult,
): BudgetExportDecision {
  if (res.error) {
    if (isMissingRelationError(res.error, CLIENT_BUDGET_CONTEXT_RELATION)) {
      return { kind: "omit_not_installed" };
    }
    const message =
      typeof res.error.message === "string" && res.error.message.length > 0
        ? res.error.message
        : "unknown error";
    return { kind: "fail", message };
  }
  if (res.data === null) {
    return { kind: "fail", message: "budget context read returned no payload" };
  }
  return { kind: "export", rows: res.data };
}
