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
import { readStudioRevenueQuery } from "@/lib/admin/business/studio-revenue";
import { readTransactionQuery } from "@/lib/admin/business/transactions";
import { PageFilters } from "@/components/admin/filters";
import { attentionRows, sampleIssues } from "@/lib/admin/issues";
import { OperationsView } from "@/app/admin/ops-alerts/operations-view";
import { LeadsView } from "@/app/admin/leads/leads-view";
import { findLeads, leadList, leadQuery } from "@/lib/admin/leads";
import { AuditView } from "@/app/admin/audit/audit-view";
import { auditQuery } from "@/lib/admin/audit-list";
import { SupportView } from "@/app/admin/support-access/support-view";
import { supportQuery, type SupportRow } from "@/lib/admin/support-list";
import { TextingView } from "@/app/admin/texting-requests/texting-view";
import { TextingRecordsView } from "@/app/admin/texting-requests/texting-records";
import { sortRows, textingRow } from "@/lib/admin/texting-list";
import type { TextingFacts } from "@/lib/sms/texting-overview";
import { TermsNoticeView } from "@/app/admin/terms-notice/terms-notice-view";
import { planTermsNotice, type EarlierNotice } from "@/lib/legal/terms-notice";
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
const common = { book, sampleGap: null, filters, view, params, controls, compare: null, loadSample: null };
const PAGES: Record<string, () => ReactNode> = {
  "/admin": () => <OverviewView {...common} attention={attention} unreadAttention={[]} />,
  "/admin/revenue": () => <RevenueView {...common} query={readTransactionQuery(params)} studioQuery={readStudioRevenueQuery(params)} volume={{ payments: 412, cents: 9_600_000, studios: 24 }} exempt={null} />,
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
  "/admin/support-access": () => {
    const at = (h: number) => new Date(Date.parse(book.now) - h * 3_600_000).toISOString();
    const row = (id: number, more: Partial<SupportRow>): SupportRow => ({ studioId: book.studios[id]!.id, studio: book.studios[id]!.name, id: String(id), operator: "admin@example.test", reason: "The booking page shows no free times", parts: ["schedule", "messages"], minutes: 30, state: "open", askedAt: at(3), answerBy: at(-165), answeredAt: at(0.2), answeredBy: "owner@example.test", endsAt: at(-0.3), stoppedAt: null, stoppedSide: null, stoppedBy: null, views: [{ part: "schedule", at: at(0.1) }], ...more });
    return <SupportView query={supportQuery(params)} found={{ counts: { open: 1, waiting: 2, ended: 14, stopped: 1, not_allowed: 3 }, rows: [row(0, {}), row(1, { state: "waiting", answeredAt: null, answeredBy: null, endsAt: null, views: [] }), row(2, { state: "stopped", askedAt: at(80), answeredAt: at(79), endsAt: at(78.5), stoppedAt: at(78.8), stoppedSide: "studio", stoppedBy: "owner@example.test", views: [] })] }} sample={false} />;
  },
  "/admin/texting-requests": () => {
    const at = (h: number) => new Date(Date.parse(book.now) - h * 3_600_000).toISOString();
    const base: TextingFacts = { country: "CA", sender: null, approval: "not_filed", carrierReason: null, shared: { kind: "approved" }, route: { kind: "shared", phone: "+16045550123" }, pause: "not_paused", limit: null, delivery: "live", switches: { send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: false } };
    const own = (approval: TextingFacts["approval"], more: Partial<TextingFacts> = {}): Partial<TextingFacts> => ({ country: "US", shared: { kind: "not_requested" }, approval, sender: { status: "active", phoneNumber: "+12125550142" }, route: { kind: "none" }, ...more });
    const facts: Partial<TextingFacts>[] = [{}, own("pending"), own("approved", { route: { kind: "own", phone: "+12125550142" } }), own("needs_changes", { carrierReason: "The website does not show the opt-in text." }), { route: { kind: "none" }, shared: { kind: "awaiting_approval", requestId: "r", requestedAt: at(5) } as TextingFacts["shared"] }];
    const rows = sortRows(facts.map((more, i) => textingRow(book.studios[i]!.id, book.studios[i]!.name, { ...base, ...more })));
    return <TextingView notice={null} sample={false} list={{ kind: "ok", unreadable: 0, truncated: false, requests: [{ requestId: "r", studioId: "s", studioName: book.studios[4]!.name, textName: book.studios[4]!.name, supportContact: "owner@example.test", requestedAt: at(5) }] }}
      records={<TextingRecordsView records={{ rows, left: 0, answered: [{ id: "1", studioId: "a", studio: book.studios[0]!.name, approved: true, at: at(300), reason: null }, { id: "2", studioId: "b", studio: book.studios[6]!.name, approved: false, at: at(600), reason: "The support address did not work." }] }} />} />;
  },
  "/admin/terms-notice": () => {
    const owner = (email: string) => ({ user_id: "u-" + email, email, active: true, confirmed: true, blocked: false, first_name: "Ana", display_name: "Ana", accepted_on: "2026-05-01", left_out: null });
    const people = ["ana", "bea", "cal", "dee"].map((name, i) => ({ id: name, name: book.studios[i]!.name, arrangement: i === 3 ? "internal" : null, invited: false, owners: [owner(name + "@example.test")] }));
    const sent = (name: string, state: EarlierNotice["state"]): EarlierNotice => ({ id: name, version: "2026-12-24", userId: "u-" + name + "@example.test", recipient: name + "@example.test", state, errorCode: null, providerId: "x" });
    return <TermsNoticeView plan={planTermsNotice(people, [sent("ana", "delivered"), sent("bea", "bounced")], { live: false, staff: [], allowed: () => true }, "2026-12-24")} stop="off" sample={false} />;
  },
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
