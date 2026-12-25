import { loadExemptStudios } from "@/lib/admin/platform-fee";
import { loadCardVolume } from "@/lib/admin/business/card-volume";
import { readStudioRevenueQuery } from "@/lib/admin/business/studio-revenue";
import { readTransactionQuery } from "@/lib/admin/business/transactions";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { BusinessFilters, openBusinessPage, type AdminPageProps } from "../business-page";
import { ExemptStudios } from "./exempt-studios";
import { RevenueView } from "./revenue-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Revenue · Admin", robots: { index: false, follow: false } };

export default async function RevenuePage(props: AdminPageProps) {
  await requirePlatformAdmin();
  const [page, exempt] = await Promise.all([openBusinessPage(props, true), loadExemptStudios(createAdminClient())]);
  const volume = await loadCardVolume(page.book, page.filters);
  return <RevenueView {...page} volume={volume} query={readTransactionQuery(page.params)} studioQuery={readStudioRevenueQuery(page.params)} controls={<BusinessFilters {...page} />} exempt={page.sample ? null : <div className="mt-8"><ExemptStudios exempt={exempt} /></div>} />;
}
