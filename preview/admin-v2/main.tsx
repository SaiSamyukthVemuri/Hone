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
import type { AttentionRow } from "@/lib/admin/attention";
import { currenciesOf } from "@/lib/admin/business/definitions";
import { dayOf, readFilters, readView } from "@/lib/admin/business/period";
import { buildSample, SAMPLE_NOW } from "@/lib/admin/business/sample";
import "./preview.css";

const params = Object.fromEntries(new URLSearchParams(location.search));
const { book } = buildSample();
const filters = readFilters(params, new Date(SAMPLE_NOW));
const view = readView(params.view);
const attention: AttentionRow[] = [
  { key: "receipts", tone: "danger", title: "Receipt emails failed", detail: "9 receipts across 3 studios", action: "Review receipts", href: "#" },
  { key: "unpaid", tone: "warning", title: "Payments past due", detail: "2 studios owe $148", action: "Review billing", href: "#" },
  { key: "lapses", tone: "warning", title: "Invitations expiring", detail: "5 owners have 2 days left", action: "View alerts", href: "#" },
];
const { period, currency } = filters;
const controls = <PageFilters period={period.key} from={period.from} to={period.to} currency={currency} currencies={currenciesOf(book)} today={dayOf(book.now)} />;
const common = { book, sampleMissing: false, filters, view, params, controls, compare: null, loadSample: null };
const PAGES: Record<string, () => ReactNode> = {
  "/admin": () => <OverviewView {...common} attention={attention} unreadAttention={[]} />,
  "/admin/revenue": () => <RevenueView {...common} query={readTransactionQuery(params)} exempt={null} />,
  "/admin/subscriptions": () => <SubscriptionsView {...common} query={readSubscriptionQuery(params)} held={null} />,
  "/admin/taxes": () => <TaxesView {...common} place={params.place ?? ""} registration="" reviews={sampleReviews(book, { invoiceReviews: [], registrations: [] })} collection={null} />,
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
