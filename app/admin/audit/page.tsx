import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/admin";
import { auditQuery } from "@/lib/admin/audit-list";
import { loadSample } from "@/lib/admin/business/book-reads";
import { readAdminActionEvents } from "@/lib/audit/admin-actions";
import { AuditView } from "./audit-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Audit history · Admin", robots: { index: false, follow: false } };

export default async function AdminAuditPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user)) {
    redirect("/no-access");
  }
  const query = auditQuery((await searchParams) ?? {});
  const [found, sample] = await Promise.all([readAdminActionEvents(query), loadSample()]);
  return <AuditView query={query} found={found} sample={sample !== null} />;
}
