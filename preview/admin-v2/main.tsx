import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";
import { AdminShell } from "@/app/admin/admin-shell";
import { OverviewView } from "@/app/admin/overview-view";
import { RevenueView } from "@/app/admin/revenue/revenue-view";
import { SubscriptionsView } from "@/app/admin/subscriptions/subscriptions-view";
import { TaxesView } from "@/app/admin/taxes/taxes-view";
import { UsersView } from "@/app/admin/users/users-view";
import { readUsersQuery } from "@/lib/admin/business/studio-use";
import { sampleReviews } from "@/lib/admin/business/tax-reviews";
import { readSubscriptionQuery } from "@/lib/admin/business/subscription-list";
import { readTransactionQuery } from "@/lib/admin/business/transactions";
import { PageFilters } from "@/components/admin/filters";
import { attentionRows, sampleIssues } from "@/lib/admin/issues";
import { OperationsView } from "@/app/admin/ops-alerts/operations-view";
import { LeadsView } from "@/app/admin/leads/leads-view";
import { findLeads, leadList, leadQuery } from "@/lib/admin/leads";
import { AuditView } from "@/app/admin/audit/audit-view";
import { auditQuery } from "@/lib/admin/audit-list";
import { currenciesOf } from "@/lib/admin/business/definitions";
import { dayOf, readFilters, readView } from "@/lib/admin/business/period";
import { buildSample, SAMPLE_NOW } from "@/lib/admin/business/sample";
import "./preview.css";

const params = Object.fromEntries(new URLSearchParams(location.search));
const sample = buildSample();
const { book } = sample;
const issues = sampleIssues(sample);
const filters = readFilters(params, new Date(SAMPLE_NOW));
const view = readView(params.view);
const attention = attentionRows(issues);
const { period, currency } = filters;
const controls = <PageFilters period={period.key} from={period.from} to={period.to} currency={currency} currencies={currenciesOf(book)} today={dayOf(book.now)} />;
const common = { book, sampleMissing: false, filters, view, params, controls, compare: null, loadSample: null };
const PAGES: Record<string, () => ReactNode> = {
  "/admin": () => <OverviewView {...common} attention={attention} unreadAttention={[]} />,
  "/admin/revenue": () => <RevenueView {...common} query={readTransactionQuery(params)} exempt={null} />,
  "/admin/subscriptions": () => <SubscriptionsView {...common} query={readSubscriptionQuery(params)} held={null} />,
  "/admin/taxes": () => <TaxesView {...common} place={params.place ?? ""} registration="" reviews={sampleReviews(book, { invoiceReviews: [], registrations: [] })} collection={null} />,
  "/admin/ops-alerts": () => <OperationsView data={{ issues, names: new Map(book.studios.map((x) => [x.id, x.name])), owed: new Map(), unread: [], now: book.now, sample, alertTotal: 12 }} query={{ show: params.show === "resolved" ? "resolved" : "open", issue: params.issue ?? "", studio: params.studio ?? "", records: params.records === "all", page: 1, done: "" }} technical={[]} receipts={new Map()} past={null} readLimit={1000} checks={null} />,
  "/admin/leads": () => {
    const at = (h: number) => new Date(Date.parse(book.now) - h * 3_600_000).toISOString();
    const demo = (id: string, name: string, h: number, more: object) => ({ id, name, email: name.split(" ")[0]!.toLowerCase() + "@example.test", practice_name: null, location: null, practice_type: null, practitioner_count: null, current_tool: null, status: "new", created_at: at(h), ...more });
    const demos = [demo("1", "Ada Example", 5, { practice_name: "Birch Rooms", location: "Toronto, Ontario", practice_type: "electrolysis", practitioner_count: "1", current_tool: "Paper" }), demo("2", "Bea Example", 80, { practice_name: "Larch Clinic", location: "Austin, Texas", practice_type: "both", practitioner_count: "2-5" }), demo("3", "Cal Example", 200, { status: "contacted" })];
    const leads = leadList(demos, [{ id: "w", email: "dee@example.test", practice_name: "Alder", created_at: at(30) }], [{ id: "s", name: "Cedar Room", owner_email: "cal@example.test" }], Date.parse(book.now));
    const query = leadQuery(params);
    const alert = { id: "a", lead_kind: "demo_request" as const, demo_request_id: "1", waitlist_id: null, status: "accepted" as const, attempt_count: 1, next_attempt_at: at(5), accepted_at: at(5), failed_at: null, last_error_code: null, last_error_at: null, created_at: at(5) };
    return <LeadsView query={query} leads={leads} found={findLeads(leads.lists[query.view], query)} studiosRead alerts={{ loadError: false, failedPage: 1, byDemoRequest: new Map([["1", alert]]), byWaitlist: new Map(), counts: { pending: 0, sending: 0, accepted: 1, failed: 0 }, failed: [], failedLeadNames: new Map() }} config={{ state: "ready", maskedRecipients: ["h•••@example.test"] }} retryNotice={null} sample={false} />;
  },
  "/admin/audit": () => <AuditView query={auditQuery(params)} found={{ total: 128, page: 1, names: new Map(book.studios.map((x) => [x.id, x.name])), rows: ["studio_suspended", "issue_resolved", "support_access_allowed", "invoice_tax_reviewed", "studio_offer_made", "receipt_sent_again", "studio_created", "hone_business_exported"].map((action, i) => ({ id: "00000000-0000-4000-8000-00000000000" + i, createdAt: new Date(Date.parse(book.now) - i * 5_400_000).toISOString(), actorEmail: "admin@example.test", actorUserId: null, actorRole: action === "support_access_allowed" ? "owner" : "admin", studioId: i % 4 === 1 ? null : book.studios[i]!.id, targetType: "studio", targetId: null, action, outcome: i === 5 ? "failed" : i === 4 ? "blocked" : "succeeded", source: "admin", metadata: i === 5 ? { reason: "command_failed" } : {} })) }} sample={false} />,
  "/admin/users": () => <UsersView {...common} query={readUsersQuery(params)} />,
};

createRoot(document.getElementById("root")!).render(
  <div className="admin">
    <AdminShell place="Kappa test site" aside={<span>Sample data on</span>} name="Hone Admin" email="admin@example.test" badge={<span className="rounded bg-danger-surface px-[0.6875rem] text-xs font-bold leading-[1.5625rem] text-danger-fg">3</span>} foot={null}
      newStudio={<a href="#new" className="flex h-[2.625rem] items-center justify-center gap-3.5 rounded-md bg-accent text-sm font-bold text-on-accent"><span aria-hidden="true">+</span>New studio</a>}>
      {PAGES[params.page ?? "/admin"]!()}
    </AdminShell>
  </div>,
);
