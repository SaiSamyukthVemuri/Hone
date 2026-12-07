import "server-only";
import { createClient } from "@/lib/supabase/server";
import { isMissingRelationError } from "@/lib/supabase/missing-relation";
import {
  CLIENT_BUDGET_CONTEXT_RELATION,
  isClientBudgetLevel,
  type ClientBudgetLevel,
} from "./levels";

export type ClientBudgetContextState =
  | { status: "available"; budgetLevel: ClientBudgetLevel | null; budgetNotes: string; updatedAt: string | null }
  // The table exists, the query succeeded, and this client has no row yet.
  // The normal state for every client until their first save.
  | { status: "empty" }
  // Migration-first skew ONLY: 0183 has not been applied (or was rolled
  // back). The feature is not installed; the rest of the page is unaffected.
  | { status: "not_installed" }
  // Anything else: permission, RLS, network, timeout, malformed response.
  // The truth is unknown, so the UI must NOT offer a blank editable form.
  | { status: "unavailable" };

export async function getClientBudgetContext(
  clientId: string,
): Promise<ClientBudgetContextState> {
  let supabase;
  try {
    supabase = await createClient();
  } catch {
    return { status: "unavailable" };
  }

  let data: Record<string, unknown> | null;
  let error: unknown;
  try {
    const res = await supabase
      .from(CLIENT_BUDGET_CONTEXT_RELATION)
      .select("budget_level, budget_notes, updated_at")
      .eq("client_id", clientId)
      .maybeSingle();
    data = res.data as Record<string, unknown> | null;
    error = res.error;
  } catch {
    return { status: "unavailable" };
  }

  if (error) {
    return isMissingRelationError(error, CLIENT_BUDGET_CONTEXT_RELATION)
      ? { status: "not_installed" }
      : { status: "unavailable" };
  }

  if (!data) return { status: "empty" };

  const level = data.budget_level;
  return {
    status: "available",
    budgetLevel: isClientBudgetLevel(level) ? level : null,
    budgetNotes:
      typeof data.budget_notes === "string" ? data.budget_notes : "",
    updatedAt: typeof data.updated_at === "string" ? data.updated_at : null,
  };
}
