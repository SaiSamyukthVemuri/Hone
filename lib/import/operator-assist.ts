import "server-only";
import { createClient } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/admin";

export async function isImportOperator(): Promise<boolean> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return isAdmin(user?.email);
}

export const IMPORT_OPERATOR_ASSISTED_DENIAL =
  "Import is currently operator-assisted. Email support@hone.care and Hone will bring your clients and treatment history over for you.";

export const IMPORT_SUPPORT_MAILTO =
  "mailto:support@hone.care?subject=Import%20assistance";
