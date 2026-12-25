import { loadComparison } from "@/lib/admin/business/book-reads";
import { loadTaxReviews } from "@/lib/admin/business/tax-review-reads";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { onSyntheticKappa } from "@/lib/sms/kappa-simulation";
import { InvoicesView } from "./invoices-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Invoices to review · Admin", robots: { index: false, follow: false } };

export default async function TaxInvoicesPage() {
  await requirePlatformAdmin();
  const { invoices, sample } = await loadTaxReviews();
  const known = sample || (await loadComparison()).state === "ok";
  return <InvoicesView invoices={invoices} sample={sample} known={known} live={!onSyntheticKappa()} />;
}
