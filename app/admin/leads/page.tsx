import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { loadSample } from "@/lib/admin/business/book-reads";
import { findLeads, leadList, leadQuery, type DemoRequest, type OwnerStudio, type WaitlistSignup } from "@/lib/admin/leads";
import { fetchAllRows } from "@/lib/export/paginate";
import { dbErrorCode } from "@/lib/logging/error-class";
import { leadAlertConfigurationStatus } from "@/lib/platform-leads/alert-delivery";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { failedPageFrom, leadAlertRetryNoticeFrom, loadLeadAlerts } from "../lead-alerts";
import { LeadsView } from "./leads-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Leads · Admin", robots: { index: false, follow: false } };

async function loadLeads() {
  const admin = createAdminClient();
  const [demos, signups, studios] = await Promise.all([
    fetchAllRows<DemoRequest>(async (from, to) => await admin.from("demo_requests")
      .select("id, name, email, practice_name, location, practice_type, practitioner_count, current_tool, status, created_at").order("id").range(from, to), { rowKey: (row) => row.id }),
    fetchAllRows<WaitlistSignup>(async (from, to) => await admin.from("waitlist").select("id, email, practice_name, created_at").order("id").range(from, to), { rowKey: (row) => row.id }),
    fetchAllRows<OwnerStudio>(async (from, to) => await admin.from("studios").select("id, name, owner_email").order("id").range(from, to), { rowKey: (row) => row.id }),
  ]);
  for (const { error } of [demos, signups]) if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
  return { demos: demos.data ?? [], signups: signups.data ?? [], studios: studios.error ? null : studios.data };
}

export default async function LeadsPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePlatformAdmin();
  const params = (await searchParams) ?? {};
  const query = leadQuery(params);
  const [{ demos, signups, studios }, sample] = await Promise.all([loadLeads(), loadSample()]);
  const leads = leadList(demos, signups, studios ?? [], Date.now());
  const found = findLeads(leads.lists[query.view], query);
  const ids = found.shown.map((lead) => lead.id);
  const alerts = await loadLeadAlerts(createAdminClient, query.view === "waitlist" ? [] : ids, query.view === "waitlist" ? ids : [], failedPageFrom(params.leadAlertsFailedPage));
  return <LeadsView query={query} leads={leads} found={found} studiosRead={studios !== null} alerts={alerts} config={leadAlertConfigurationStatus()} retryNotice={leadAlertRetryNoticeFrom(params.leadAlertRetry)} sample={sample !== null} />;
}
