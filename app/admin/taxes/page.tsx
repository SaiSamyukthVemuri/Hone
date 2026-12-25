import { Suspense } from "react";
import { one } from "@/lib/admin/business/period";
import { loadTaxReviews } from "@/lib/admin/business/tax-review-reads";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { BusinessFilters, openBusinessPage, type AdminPageProps } from "../business-page";
import { TaxCollection } from "./collection";
import { TaxesView } from "./taxes-view";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Taxes · Admin", robots: { index: false, follow: false } };

export default async function TaxesPage(props: AdminPageProps) {
  await requirePlatformAdmin();
  const [page, reviews] = await Promise.all([openBusinessPage(props), loadTaxReviews()]);
  const collection = page.sample ? null : <div className="mt-8"><Suspense fallback={<p role="status" className="text-sm text-fg-muted">Asking Stripe where Hone collects…</p>}><TaxCollection /></Suspense></div>;
  return <TaxesView {...page} place={one(page.params.place)} registration={one(page.params.registration)} reviews={reviews} controls={<BusinessFilters {...page} />} collection={collection} />;
}
