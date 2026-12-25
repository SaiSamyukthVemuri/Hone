import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { loadSample } from "@/lib/admin/business/book-reads";
import { supportQuery } from "@/lib/admin/support-list";
import { loadSupportOverview } from "@/lib/admin/support-reads";
import { SupportView } from "./support-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Support access · Admin", robots: { index: false, follow: false } };

export default async function SupportAccessPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePlatformAdmin();
  const query = supportQuery((await searchParams) ?? {});
  const [found, sample] = await Promise.all([loadSupportOverview(query), loadSample()]);
  return <SupportView query={query} found={found} sample={sample !== null} />;
}
