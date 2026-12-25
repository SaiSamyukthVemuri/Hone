import "server-only";
import { parseAdminEmails } from "@/lib/admin";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { loadStudioCommercial } from "@/lib/commercial/server";
import { regionLabel } from "@/lib/commercial/regions";
import { dbErrorCode } from "@/lib/logging/error-class";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { timezoneName } from "@/lib/studios/timezone-labels";
import { PLANS, planAmountLabel, subscriptionMoney } from "@/lib/subscriptions/plans";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { loadOverview } from "./attention-reads";
import { loadSample } from "./business/book-reads";
import { moneyText } from "./business/format";
import { dayOf, shortDay } from "./business/period";
import { changesSubscriptions } from "@/lib/commercial/stripe-test-mode";
import { LIFECYCLES } from "./lifecycle";
import { readStripeBilling } from "./renewals";
import { accessLabel, isSampleStudio, sampleStudioPage, type Closure, type Deletion, type Fact, type Impact, type Label, type Pause, type StudioPage, type TeamMember } from "./studio-page";

type Answer<T> = PromiseLike<{ data: T; error: unknown }>;
async function read<T>(name: string, unread: string[], ask: () => Answer<T>): Promise<T | null> {
  const { data, error } = await Promise.resolve(ask()).catch((reason: unknown) => ({ data: null, error: reason }));
  if (!error) return data;
  unread.push(name);
  console.error(JSON.stringify({ event: "admin_studio_read_failed", read: name, reason: dbErrorCode(error), timestamp: new Date().toISOString() }));
  return null;
}
const INVOICE = { paid: "Paid", open: "Not paid yet", uncollectible: "Given up by Stripe", void: "Voided, nothing owed" } as const;
const approvers = () => new Set(parseAdminEmails(process.env.ADMIN_EMAILS)).size;

type ClosureRow = { id: string; kind: Closure["kind"]; billing: Closure["billing"]; reason: string; started_at: string; started_by_email: string; hone_studio_closure_members: { member_id: string }[]; hone_studio_messages: { kind: string }[] };
type DeletionRow = { id: string; state: Deletion["state"]; reason: string; keep_until: string; retention_note: string; requested_at: string; requested_by: string; requested_by_email: string };
type ImpactRow = { team: number; appointments: number; reminders: number; clients: number; charts: number; unpaid_invoices: number; subscription_runs: boolean };

export async function loadStudioPage(id: string): Promise<StudioPage | null> {
  const user = await requirePlatformAdmin();
  if (isSampleStudio(id)) {
    const sample = await loadSample();
    return sample && sampleStudioPage(sample, id, approvers());
  }
  if (!STUDIO_ID_SHAPE.test(id)) return null;
  const admin = createAdminClient();
  const unread: string[] = [];
  const [overview, commercial, studio, closureRow, pauseRow, deletionRow, impactRow, staff, desk, rateRow, priceRow] = await Promise.all([
    loadOverview(),
    loadStudioCommercial(id),
    read("studio", unread, () => admin.from("studios").select("timezone").eq("id", id).maybeSingle()),
    read("suspension", unread, () => admin.from("hone_studio_closures").select("id, kind, billing, reason, started_at, started_by_email, hone_studio_closure_members(member_id), hone_studio_messages(kind)").eq("studio_id", id).is("ended_at", null).maybeSingle() as unknown as Answer<ClosureRow | null>),
    read("billing pause", unread, () => admin.from("hone_billing_pauses").select("state, reason, asked_at").eq("studio_id", id).in("state", ["asked", "paused", "resuming"]).maybeSingle() as unknown as Answer<{ state: Pause["state"]; reason: string; asked_at: string } | null>),
    read("deletion request", unread, () => admin.from("hone_studio_deletion_requests").select("id, state, reason, keep_until, retention_note, requested_at, requested_by, requested_by_email").eq("studio_id", id).in("state", ["requested", "approved"]).maybeSingle() as unknown as Answer<DeletionRow | null>),
    read("what a decision touches", unread, () => admin.rpc("hone_studio_impact", { p_studio: id }) as unknown as Answer<ImpactRow | null>),
    read("team", unread, () => admin.from("practitioners").select("id, display_name, email, role, active").eq("studio_id", id).order("role").order("display_name") as unknown as Answer<{ id: string; display_name: string; email: string | null; role: string; active: boolean }[]>),
    read("front desk", unread, () => admin.from("studio_receptionists").select("id, display_name, active").eq("studio_id", id).order("display_name") as unknown as Answer<{ id: string; display_name: string; active: boolean }[]>),
    read("price", unread, () => admin.from("hone_subscription_changes").select("price_minor").eq("studio_id", id).order("id", { ascending: false }).limit(1).maybeSingle() as unknown as Answer<{ price_minor: number | null } | null>),
    read("agreed price", unread, () => admin.from("hone_offer_prices").select("agreement_id, hone_studio_agreements!inner(state)").eq("studio_id", id).is("applied_at", null).is("ended_at", null).eq("hone_studio_agreements.state", "accepted").limit(1).maybeSingle() as unknown as Answer<{ agreement_id: string } | null>),
  ]);
  const record = overview.studios.find((s) => s.id === id);
  if (!record) return null;
  if (!commercial) unread.push("agreement");
  const sub = record.subscription === "unknown" ? null : record.subscription;
  if (record.subscription === "unknown") unread.push("subscription");
  const running = sub && !sub.canceledAt ? sub : null;
  const billing = running ? (await readStripeBilling(running))?.answer ?? null : null;

  const waiting = new Set((closureRow?.hone_studio_closure_members ?? []).map((m) => m.member_id));
  const here = (row: { id: string; active: boolean }) => row.active || waiting.has(row.id);
  const team: TeamMember[] = [
    ...(staff ?? []).filter(here).map((p) => ({ id: p.id, kind: "practitioner" as const, role: p.role === "owner" ? "owner" as const : "practitioner" as const, name: p.display_name, email: p.email })),
    ...(desk ?? []).filter(here).map((p) => ({ id: p.id, kind: "receptionist" as const, role: "receptionist" as const, name: p.display_name, email: null })),
  ];
  const agreement = commercial?.inForce ?? commercial?.open ?? null;
  const plan = running?.plan ?? agreement?.plan ?? null;
  const limits = running ? { p: PLANS[running.plan].practitionerLimit, r: PLANS[running.plan].receptionistLimit } : agreement ? { p: agreement.practitioners, r: agreement.receptionists } : { p: null, r: null };
  const pause = pauseRow ? { state: pauseRow.state, reason: pauseRow.reason, at: pauseRow.asked_at } : null;
  const closure = closureRow ? { id: closureRow.id, kind: closureRow.kind, billing: closureRow.billing, reason: closureRow.reason, at: closureRow.started_at, by: closureRow.started_by_email, told: closureRow.kind === "archived" || (closureRow.hone_studio_messages ?? []).some((m) => m.kind === "access_suspended") } : null;
  const rate: Fact = record.subscription === "unknown" ? { value: "Unknown", note: "Could not be read", tone: "bad" }
    : running ? { value: (rateRow?.price_minor != null ? moneyText(Number(rateRow.price_minor)) : planAmountLabel(running.plan).replace(" USD", "")) + " / mo", note: `${PLANS[running.plan].label} plan in USD` } : { value: "$0", note: sub ? "Subscription ended" : record.kind.label };
  const renewal: Fact = !running ? { value: "None", note: record.lifecycle.stopsAt ? `Free access ends ${shortDay(dayOf(record.lifecycle.stopsAt))}` : "Nothing to renew" }
    : pause && pause.state !== "asked" ? { value: "Paused", note: "Nothing is charged", tone: "warn" }
    : running.unpaidSince ? { value: "Past due", note: `Unpaid since ${shortDay(dayOf(running.unpaidSince))}`, tone: "bad" }
    : running.cancelAt ? { value: shortDay(dayOf(running.cancelAt)), note: "Ends, no renewal", tone: "warn" }
    : billing?.renewsAt ? { value: shortDay(dayOf(billing.renewsAt)), note: "Auto-renew on", tone: "good" } : { value: "Unknown", note: "Stripe did not answer" };
  const status: Label = pause && pause.state !== "asked" ? { label: "Billing paused", tone: "warning" } : record.subscription === "unknown" ? { label: "Billing unknown", tone: "warning" }
    : running ? (running.unpaidSince ? { label: "Payment failed", tone: "danger" } : { label: "Paid", tone: "info" }) : sub ? { label: "Canceled", tone: "neutral" } : { label: record.kind.key === "internal" ? "Internal" : record.kind.key === "offer" || record.kind.key === "none" ? "No plan" : "Free", tone: "neutral" };
  const open = LIFECYCLES[record.lifecycle.key];
  const place = commercial?.account?.region ? regionLabel(commercial.account.country === "US" ? "US" : "CA", commercial.account.region) : null;
  return {
    id, name: record.name, sample: false, now: new Date().toISOString(), owner: { name: record.ownerName, email: record.ownerEmail }, createdAt: record.createdAt, lastActivityAt: record.lastActivityAt,
    facts: [plan ? PLANS[plan].label + " plan" : "No plan", ...(place ? [place] : []), ...(studio ? [timezoneName((studio as { timezone: string }).timezone)] : [])],
    access: accessLabel(closure, record.lifecycle.key === "active" ? { label: "Access active", tone: "success" } : { label: open.label, tone: open.tone }), billing: status, rate, renewal,
    practitioners: { used: team.filter((p) => p.kind === "practitioner").length, limit: limits.p }, receptionists: { used: team.filter((p) => p.kind === "receptionist").length, limit: limits.r },
    team, closure, pause,
    impact: impactRow && ({ team: impactRow.team, appointments: impactRow.appointments, reminders: Number(impactRow.reminders), clients: impactRow.clients, charts: impactRow.charts, unpaidInvoices: impactRow.unpaid_invoices, subscriptionRuns: impactRow.subscription_runs } satisfies Impact),
    deletion: deletionRow && { id: deletionRow.id, state: deletionRow.state, reason: deletionRow.reason, keepUntil: deletionRow.keep_until, note: deletionRow.retention_note, at: deletionRow.requested_at, by: deletionRow.requested_by_email, mine: deletionRow.requested_by === user.id },
    payments: running ? billing && billing.invoices.map((i) => ({ id: i.id, at: new Date(i.date * 1000).toISOString(), text: subscriptionMoney(i.total, i.currency), status: INVOICE[i.status] })) : [],
    issues: overview.attention.filter((a) => a.href === "/admin/studios/" + id).map((a) => ({ key: a.key, title: a.facts[0]?.text ?? a.title, detail: a.facts.map((f) => (f.at ? `${f.text} ${shortDay(dayOf(f.at))}` : f.text)).slice(1).join(", ") || (a.facts[0]?.at ? shortDay(dayOf(a.facts[0].at)) : ""), href: running ? "/admin/studios/" + id + "#subscription" : "/admin/studios/" + id + "#agreement" })),
    offer: commercial?.waiting ? { id: commercial.waiting.id, headline: commercial.waiting.statement.headline, at: commercial.waiting.sentAt ?? commercial.waiting.createdAt } : null, priceWaiting: Boolean(running && priceRow),
    canPause: Boolean(running) && changesSubscriptions(), approvers: approvers(), unread: [...new Set([...unread, ...overview.unread])],
  };
}
