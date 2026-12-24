import { FormattedDateTime } from "@/components/formatted-date-time";
import { PageHeader } from "@/components/ui/page-header";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { dbErrorCode } from "@/lib/logging/error-class";
import { leadAlertConfigurationStatus } from "@/lib/platform-leads/alert-delivery";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { markDemoContactedAction } from "../actions";
import { failedPageFrom, LeadAlertCell, LeadAlertsCard, leadAlertRetryNoticeFrom, loadLeadAlerts, type LeadAlertsView } from "../lead-alerts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Leads · Admin", robots: { index: false, follow: false } };

type WaitlistRow = {
  id: string;
  email: string;
  practice_name: string | null;
  created_at: string;
};

type DemoRequestRow = {
  id: string;
  name: string;
  email: string;
  practice_name: string | null;
  location: string | null;
  practice_type: string | null;
  practitioner_count: string | null;
  current_tool: string | null;
  status: string | null;
  created_at: string;
};

const OPEN_SHOWN = 100;
const DEMO_COLUMNS = "id, name, email, practice_name, location, practice_type, practitioner_count, current_tool, status, created_at";

async function loadLeads() {
  const admin = createAdminClient();
  const [waitlist, open, answered] = await Promise.all([
    admin.from("waitlist").select("id, email, practice_name, created_at", { count: "exact" }).order("created_at", { ascending: false }).limit(20),
    // Constraint: the same rule as the number on Overview, so every counted request can be answered here.
    admin.from("demo_requests").select(DEMO_COLUMNS, { count: "exact" }).or("status.is.null,status.neq.contacted").order("created_at", { ascending: false }).limit(OPEN_SHOWN),
    admin.from("demo_requests").select(DEMO_COLUMNS).eq("status", "contacted").order("created_at", { ascending: false }).limit(20),
  ]);
  for (const { error } of [waitlist, open, answered]) if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
  return { waitlist: (waitlist.data ?? []) as WaitlistRow[], total: waitlist.count ?? 0, open: (open.data ?? []) as DemoRequestRow[], openTotal: open.count ?? 0, answered: (answered.data ?? []) as DemoRequestRow[] };
}

export default async function LeadsPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePlatformAdmin();
  const params = (await searchParams) ?? {};
  const { waitlist, total, open, openTotal, answered } = await loadLeads();
  const demoRequests = [...open, ...answered];
  const alerts = await loadLeadAlerts(createAdminClient, demoRequests.map((r) => r.id), waitlist.map((r) => r.id), failedPageFrom(params.leadAlertsFailedPage));
  return (
    <div className="flex flex-col gap-10">
      <PageHeader title="Leads" description="Demo requests and early-access signups from the website." />
      <LeadAlertsCard config={leadAlertConfigurationStatus()} view={alerts} retryNotice={leadAlertRetryNoticeFrom(params.leadAlertRetry)} />
      <DemoRequestsSection rows={demoRequests} subtitle={demoSubtitle(open.length, openTotal, answered.length)} alerts={alerts} />
      <WaitlistSection rows={waitlist} total={total} alerts={alerts} />
    </div>
  );
}

function demoSubtitle(shown: number, total: number, answered: number): string {
  if (shown + answered === 0) return "No requests yet.";
  const open = total === 0 ? "None to answer." : total > shown ? `${total} to answer. The newest ${shown} are shown.` : `${total} to answer.`;
  return answered > 0 ? `${open} The latest answered ones follow.` : open;
}

function SectionShell({
  id,
  title,
  subtitle,
  children,
}: {
  id?: string;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="flex scroll-mt-4 flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {subtitle && <p className="mt-1 text-sm text-fg-muted">{subtitle}</p>}
      </div>
      {children}
    </section>
  );
}

function WaitlistSection({
  rows,
  total,
  alerts,
}: {
  rows: WaitlistRow[];
  total: number;
  alerts: LeadAlertsView;
}) {
  return (
    <SectionShell
      title="Waitlist"
      subtitle={rows.length === 0 ? "Nobody has signed up yet." : `${total} total. Latest ${rows.length} shown.`}
    >
      <div hidden={rows.length === 0} className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="min-w-full text-sm">
          <thead className="bg-surface-sunken text-left text-xs uppercase tracking-wider text-fg-muted">
            <tr>
              <Th>Email</Th>
              <Th>Practice name</Th>
              <Th>Created</Th>
              <Th>Alert</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-medium">{r.email}</Td>
                <Td className="text-fg-muted">
                  {r.practice_name ?? ""}
                </Td>
                <Td className="text-fg-muted">
                  <FormattedDateTime iso={r.created_at} />
                </Td>
                <Td>
                  <LeadAlertCell alert={alerts.byWaitlist.get(r.id)} loadError={alerts.loadError} />
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SectionShell>
  );
}

function DemoRequestsSection({
  rows,
  subtitle,
  alerts,
}: {
  rows: DemoRequestRow[];
  subtitle: string;
  alerts: LeadAlertsView;
}) {
  return (
    <SectionShell id="demo-requests" title="Demo requests" subtitle={subtitle}>
      <div hidden={rows.length === 0} className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="min-w-full text-sm">
          <thead className="bg-surface-sunken text-left text-xs uppercase tracking-wider text-fg-muted">
            <tr>
              <Th>Name</Th>
              <Th>Email</Th>
              <Th>Practice</Th>
              <Th>Location</Th>
              <Th>Type</Th>
              <Th>Count</Th>
              <Th>Tool</Th>
              <Th>Status</Th>
              <Th>Created</Th>
              <Th>Alert</Th>
              <Th></Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="font-medium">{r.name}</Td>
                <Td className="text-fg-muted">
                  {r.email}
                </Td>
                <Td>{r.practice_name ?? ""}</Td>
                <Td>{r.location ?? ""}</Td>
                <Td>{r.practice_type ?? ""}</Td>
                <Td>{r.practitioner_count ?? ""}</Td>
                <Td>{r.current_tool ?? ""}</Td>
                <Td>{r.status ?? "new"}</Td>
                <Td className="text-fg-muted">
                  <FormattedDateTime iso={r.created_at} />
                </Td>
                <Td>
                  <LeadAlertCell alert={alerts.byDemoRequest.get(r.id)} loadError={alerts.loadError} />
                </Td>
                <Td>
                  {r.status !== "contacted" && (
                    <form action={markDemoContactedAction}>
                      <input type="hidden" name="id" value={r.id} />
                      <button
                        type="submit"
                        className="rounded-md border border-line-strong px-2 py-1 text-xs hover:bg-surface-sunken"
                      >
                        Mark contacted
                      </button>
                    </form>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SectionShell>
  );
}

function Th({ children }: { children?: React.ReactNode }) {
  return <th className="px-3 py-2 font-medium">{children}</th>;
}

function Td({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <td className={`px-3 py-2 align-top ${className}`}>{children}</td>;
}
