import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { loadAttentionRows } from "@/lib/admin/business/attention-rows";
import { BusinessFilters, openBusinessPage, type AdminPageProps } from "./business-page";
import { OverviewView } from "./overview-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Overview · Admin", robots: { index: false, follow: false } };

export default async function AdminIndexPage(props: AdminPageProps) {
  await requirePlatformAdmin();
  const [page, attention] = await Promise.all([openBusinessPage(props), loadAttentionRows()]);
  return <OverviewView {...page} attention={attention.rows} unreadAttention={attention.unread} controls={<BusinessFilters {...page} />} />;
}
