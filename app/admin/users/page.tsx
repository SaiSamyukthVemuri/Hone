import { readUsersQuery } from "@/lib/admin/business/studio-use";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { BusinessFilters, openBusinessPage, type AdminPageProps } from "../business-page";
import { UsersView } from "./users-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Studio users · Admin", robots: { index: false, follow: false } };

export default async function UsersPage(props: AdminPageProps) {
  await requirePlatformAdmin();
  const page = await openBusinessPage(props);
  return <UsersView {...page} query={readUsersQuery(page.params)} controls={<BusinessFilters {...page} withMoney={false} />} />;
}
