import { loadSample } from "@/lib/admin/business/book-reads";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { currentTermsNoticeStop, loadTermsNotice } from "@/lib/legal/terms-notice-server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { TermsNoticeView } from "./terms-notice-view";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Terms notice · Admin", robots: { index: false, follow: false } };

export default async function TermsNoticePage() {
  await requirePlatformAdmin();
  const [plan, sample] = await Promise.all([loadTermsNotice(createAdminClient()), loadSample()]);
  return <TermsNoticeView plan={plan} stop={currentTermsNoticeStop()} sample={sample !== null} />;
}
