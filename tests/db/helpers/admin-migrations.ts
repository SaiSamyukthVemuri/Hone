import { readdirSync, readFileSync } from "node:fs";

export const ADMIN_MIGRATIONS = ["0630", "0631", "0632", "0633", "0634", "0635", "0636", "0637", "0638"];
/** The text of one file without its own transaction, for a test that rolls everything back. */
export const migrationText = (folder: "migrations" | "rollbacks", n: string) => {
  const file = readdirSync("supabase/" + folder).find((name) => name.startsWith(n + "_") && name.endsWith(folder === "migrations" ? ".sql" : ".down.sql"))!;
  return readFileSync("supabase/" + folder + "/" + file, "utf8").replace(/^(begin|commit);$/gm, "");
};
// Earlier test files leave offers, reviews and closures behind, and the ways back rightly stop at those.
export const EMPTY_ADMIN_RECORDS = "truncate public.hone_sample_rows, public.hone_issue_actions, public.hone_invoice_tax_reviews, public.hone_tax_registration_reviews, public.hone_subscription_changes, public.hone_studio_closures, public.hone_studio_deletion_requests, public.hone_billing_pauses, public.hone_offer_prices, public.hone_studio_agreements cascade";
