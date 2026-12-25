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
