import "server-only";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { addDays, formatInZone, localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createBillingStripeClient, type Subscriber } from "./billing-client";
import { isBillingLive } from "./billing-mode";
import { billingRuntimeEnabled } from "./plans";
import { announceFirstTax, attemptOf, renewalOf, renewsSoon, type TaxStartCommand } from "./tax-watch";
import { isIn, type TaxKind, type TaxPlace } from "./tax-places";
import { stripeRefusal, type TaxRegistration, type TaxSettings } from "./tax-registrations";

export type TaxProblem = "unfinished" | "charged_without_tax" | "no_place" | "tax_off";
export type TaxStudio = {
  id: string | null;
  name: string;
  country: string | null;
  state: string | null;
  renewsAt: number | null;
  tax: number;
  problems: TaxProblem[];
  invoice: string | null;
};
export type TaxHistoryRow = { at: string; who: string; what: string; place: string; detail: string | null; reason: string | null; outcome: "done" | "refused" | "unknown" };
export type EmailsWaiting = { request: string; place: string; name: string };
export type TaxOverview = {
  live: boolean;
  readAt: string;
  settings: TaxSettings | null;
  registrations: TaxRegistration[] | null;
  studios: TaxStudio[] | null;
  history: { shown: TaxHistoryRow[]; emailsWaiting: EmailsWaiting[] } | null;
};

const SUBSCRIBERS_READ = 1000;
const TARGET = "tax_place";
const ADDED = "tax_collection_started";
const ENDED = "tax_collection_ended";
export const EMAILED = "tax_emails_prepared";

const client = () => createBillingStripeClient(process.env);
export const billingKeySet = () => Boolean(process.env.HONE_BILLING_STRIPE_SECRET_KEY);
export const billingRuns = () => billingRuntimeEnabled(process.env);
export const taxDay = (seconds: number, zone: string) =>
  formatInZone(new Date(seconds * 1000), zone, "en-US", { month: "long", day: "numeric", year: "numeric" });

// Constraint: Stripe cannot delete a planned start, so a canceled one lasts one second.
export const neverStarted = (r: Pick<TaxRegistration, "from" | "until">) => r.until !== null && r.until <= r.from + 1;
export const isOver = (r: TaxRegistration) => r.state === "ended" || neverStarted(r);

const HOUR = 3600;
const NOTICE_SECONDS = 24 * HOUR;
const DRAFT_SECONDS = 2 * HOUR;

const isStuck = (invoice: NonNullable<Subscriber["invoice"]>) =>
  invoice.status === "draft" && (invoice.unfinished || invoice.created < Date.now() / 1000 - DRAFT_SECONDS);

function problemsOf({ subscription, invoice }: Subscriber, renewsAt: number | null): TaxProblem[] {
  const found: TaxProblem[] = [];
  if (invoice && isStuck(invoice)) found.push("unfinished");
  if (invoice?.status === "paid" && !invoice.taxOn) found.push("charged_without_tax");
  if (renewsAt !== null && !subscription.automatic_tax.enabled) found.push(subscription.automatic_tax.disabled_reason ? "no_place" : "tax_off");
  return found;
}

type Billing = ReturnType<typeof createBillingStripeClient>;
type Row = { attempt_id: string; studio_id: string; studio_name: string };

async function readSubscribers(billing: Billing) {
  const { list, more } = await billing.subscribers(SUBSCRIBERS_READ);
  if (more) throw new Error("too_many_subscriptions_to_read");
  return list.flatMap((s) => { const attempt = attemptOf(s.subscription, process.env); return attempt ? [{ ...s, attempt }] : []; });
}

async function readTaxStudios(billing: Billing): Promise<TaxStudio[]> {
  const list = await readSubscribers(billing);
  const { data, error } = list.length === 0 ? { data: [], error: null }
    : await createAdminClient().rpc("hone_studios_of_purchases", { p_attempts: list.map((s) => s.attempt) });
  if (error) throw new Error("billing_store_unavailable");
  const names = new Map(((data ?? []) as Row[]).map((row) => [row.attempt_id, row]));
  return list.map((s) => {
    const renewsAt = s.subscription.cancel_at || s.subscription.cancel_at_period_end ? null : s.subscription.items[0]?.current_period_end ?? null;
    return {
      id: names.get(s.attempt)?.studio_id ?? null,
      name: names.get(s.attempt)?.studio_name ?? "Studio not found",
      country: s.country, state: s.state, renewsAt,
      tax: s.invoice?.tax ?? 0, problems: problemsOf(s, renewsAt), invoice: s.invoice?.id ?? null,
    };
  });
}

const text = (value: unknown) => (typeof value === "string" ? value : null);

async function readChanges(actions: string[], limit: number) {
  const { data, error } = await createAdminClient().from("admin_action_events")
    .select("created_at, actor_email, action, outcome, request_id, target_id, metadata")
    .eq("target_type", TARGET).in("action", actions).neq("outcome", "blocked").order("created_at", { ascending: false }).limit(limit);
  if (error) throw new Error("tax_history_unavailable");
  const changeOf = (row: (typeof data)[number]) => [row.request_id, row.target_id, row.action].join(" ");
  const answered = new Set(data.filter((row) => row.outcome !== "started").map(changeOf));
  return data.filter((row) => row.outcome !== "started" || !answered.has(changeOf(row)));
}

async function readTaxHistory(): Promise<NonNullable<TaxOverview["history"]>> {
  // Constraint: a place whose emails wait must stay found, however many other changes come after it.
  const [changes, starts] = await Promise.all([readChanges([ADDED, ENDED], 200), readChanges([ADDED, EMAILED], 1000)]);
  const last = new Map<string, (typeof starts)[number]>();
  for (const row of starts) {
    if (row.target_id && !last.has(row.target_id) && (row.action === EMAILED || row.outcome !== "failed")) last.set(row.target_id, row);
  }
  const emailsWaiting = [...last].filter(([, row]) => row.action === ADDED || row.outcome === "failed")
    .map(([place, row]) => ({ request: row.request_id ?? "", place, name: text(row.metadata?.place) ?? "Unknown" }));
  const shown = changes.slice(0, 20).map((row): TaxHistoryRow => ({
    at: row.created_at, who: row.actor_email ?? "Unknown", what: row.action === ADDED ? "Start" : "End",
    place: text(row.metadata?.place) ?? "Unknown", detail: text(row.metadata?.after), reason: text(row.metadata?.reason),
    outcome: row.outcome === "succeeded" ? "done" : row.outcome === "failed" ? "refused" : "unknown",
  }));
  return { shown, emailsWaiting };
}

export async function readTaxOverview(): Promise<TaxOverview> {
  const billing = client();
  const [settings, registrations, studios, history] = await Promise.all([
    billing.taxSettings().catch(() => null),
    billing.taxRegistrations().catch(() => null),
    readTaxStudios(billing).catch(() => null),
    readTaxHistory().catch(() => null),
  ]);
  return { live: isBillingLive(process.env), readAt: new Date().toISOString(), settings, registrations, studios, history };
}

export const affectedStudios = (list: TaxStudio[]) =>
  list.map(({ name, country, state, renewsAt }) => ({ name, country, state, renews: renewsAt === null ? null : taxDay(renewsAt, "UTC") }));
export const readTaxStudiosNow = () => readTaxStudios(client()).catch(() => null);
export const readTaxRegistrationNow = async (id: string) => (await client().taxRegistrations()).find((r) => r.id === id) ?? null;

export type TaxActor = { userId: string; email: string };
export type TaxChange =
  | { status: "done" | "unannounced" | "exists" | "changed" | "unsaved" | "unread" | "unknown" | "off" | "draft" }
  | { status: "soon"; day: string | null }
  | { status: "refused"; said: string };
type Ask = { actor: TaxActor; request: string; reason: string };

const isOpen = (r: TaxRegistration, start: number) => !isOver(r) && (r.until === null || r.until > start);

// Constraint: the line in the history is saved before Stripe is asked, so no change can happen without one.
async function change(ask: Ask, action: string, place: TaxPlace, before: string, after: string, run: (key: string) => Promise<TaxRegistration>): Promise<TaxChange> {
  const line = {
    actorUserId: ask.actor.userId, actorEmail: ask.actor.email, targetType: TARGET, targetId: place.key, action, requestId: ask.request,
    metadata: { place: place.name, tax: place.tax, mode: isBillingLive(process.env) ? "live" : "test", before, after, reason: ask.reason },
  };
  if (!(await logAdminAction({ ...line, outcome: "started" }))) return { status: "unsaved" };
  try {
    const { id } = await run(["hone", ask.request, place.key, after.replace(/[^A-Za-z0-9]+/g, "-")].join("-"));
    await logAdminAction({ ...line, outcome: "succeeded", metadata: { ...line.metadata, registration: id } });
    return { status: "done" };
  } catch (error) {
    const refusal = stripeRefusal(error);
    if (!refusal) return { status: "unknown" };
    await logAdminAction({ ...line, outcome: "failed" });
    return { status: "refused", ...refusal };
  }
}

async function oweTaxStart(command: TaxStartCommand): Promise<boolean> {
  const { data, error } = await createAdminClient().rpc("owe_hone_tax_start", command);
  if (error) throw new Error("billing_store_unavailable");
  return data === true;
}

async function announceIn(place: TaxPlace, billing: Billing): Promise<void> {
  let missed = 0;
  for (const s of await readSubscribers(billing)) {
    if (s.subscription.automatic_tax.enabled && isIn(place, s) && renewsSoon(s.subscription, process.env)) {
      await announceFirstTax(s.subscription, { client: billing, env: process.env, oweStart: oweTaxStart }).catch(() => { missed += 1; });
    }
  }
  if (missed > 0) throw new Error("tax_emails_missed");
}

type EmailAsk = Omit<Ask, "reason">;

// Constraint: while Stripe's answer is missing the tax may not show yet, so only a failure is written then.
async function prepareEmails(place: TaxPlace, billing: Billing, ask: EmailAsk, answered = true): Promise<boolean> {
  const ready = await announceIn(place, billing).then(() => true, () => false);
  if (!ready) console.error(JSON.stringify({ event: "tax_start_announcement_failed", timestamp: new Date().toISOString() }));
  if (!ready || answered) {
    await logAdminAction({
      actorUserId: ask.actor.userId, actorEmail: ask.actor.email, targetType: TARGET, targetId: place.key, action: EMAILED,
      outcome: ready ? "succeeded" : "failed", requestId: ask.request, metadata: { place: place.name },
    });
  }
  return ready;
}

function monthsAfter(anchor: number, months: number): number {
  const first = new Date(anchor * 1000);
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + months + 1, 0)).getUTCDate();
  const then = new Date(first);
  then.setUTCMonth(first.getUTCMonth() + months, Math.min(first.getUTCDate(), lastDay));
  return then.getTime() / 1000;
}

function lastRenewalBefore(start: number, anchor: number): number {
  const [from, to] = [new Date(anchor * 1000), new Date(start * 1000)];
  const months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth();
  const same = monthsAfter(anchor, months);
  return same < start ? same : monthsAfter(anchor, months - 1);
}

// Constraint: Stripe keeps a renewal invoice as a draft for about an hour, and a start in that hour still taxes it.
function renewsTooClose({ subscription, invoice, renewedAt, anchor }: Subscriber, from: "now" | number): boolean {
  const next = renewalOf(subscription, process.env)!.at;
  if (from === "now" && invoice?.status === "draft") return true;
  const now = Date.now() / 1000;
  const start = from === "now" ? now : from;
  if (next >= start - DRAFT_SECONDS && next < now + NOTICE_SECONDS) return true;
  const last = start > next ? lastRenewalBefore(start, anchor) : renewedAt;
  return last !== null && last >= start - DRAFT_SECONDS;
}

function firstDayThatWorks(there: Subscriber[], from: "now" | number, zone: string): string | null {
  const asked = localDateString(from === "now" ? new Date() : new Date(from * 1000), zone);
  const works = (day: string) => {
    const midnight = Math.floor(utcInstantFromLocal(day, "00:00", zone).getTime() / 1000);
    return !there.some((s) => renewsTooClose(s, midnight));
  };
  return Array.from({ length: 31 }, (_, i) => addDays(asked, i + 1)).find(works) ?? null;
}

export async function startTaxIn(place: TaxPlace, kind: TaxKind | null, from: "now" | number, ask: Ask): Promise<TaxChange> {
  const billing = client();
  const all = await billing.taxRegistrations().catch(() => null);
  if (!all) return { status: "unread" };
  const same = all.filter((r) => r.place?.key === place.key);
  if (same.some((r) => isOpen(r, from === "now" ? Date.now() / 1000 : from))) {
    return { status: (await prepareEmails(place, billing, ask)) ? "exists" : "unannounced" };
  }
  const there = await readSubscribers(billing).then((list) => list.filter((s) => isIn(place, s)), () => null);
  const taxed = there?.filter((s) => s.subscription.automatic_tax.enabled && renewalOf(s.subscription, process.env));
  if (!there || !taxed || taxed.some((s) => !s.invoice)) return { status: "unread" };
  // Constraint: Stripe taxes a draft when it is finished, so a stuck one could carry the tax on any later day.
  if (there.some(({ invoice }) => invoice?.taxOn && isStuck(invoice))) return { status: "draft" };
  if (taxed.some((s) => renewsTooClose(s, from))) return { status: "soon", day: firstDayThatWorks(taxed, from, place.zone) };
  const type = kind === "simplified" ? "simplified, " : kind === "standard" ? "normal, " : "";
  const after = type + (from === "now" ? "from now" : "from " + taxDay(from, place.zone));
  const result = await change(ask, ADDED, place, same.length ? "ended" : "none", after, (key) => billing.addTaxRegistration({ place, kind, from }, key));
  if (result.status === "unknown") await prepareEmails(place, billing, ask, false);
  if (result.status !== "done") return result;
  return (await prepareEmails(place, billing, ask)) ? result : { status: "unannounced" };
}

export async function emailOwnersIn(place: TaxPlace, ask: EmailAsk): Promise<TaxChange> {
  const billing = client();
  const all = await billing.taxRegistrations().catch(() => null);
  if (!all) return { status: "unread" };
  if (!all.some((r) => r.place?.key === place.key && !isOver(r))) return { status: "changed" };
  return { status: (await prepareEmails(place, billing, ask)) ? "done" : "unannounced" };
}

export async function endTaxIn(r: TaxRegistration & { place: TaxPlace }, at: "now" | number, ask: Ask): Promise<TaxChange> {
  const { place } = r;
  const coming = r.state === "coming";
  const before = (coming ? "starts " : "since ") + taxDay(r.from, place.zone);
  const after = coming ? "canceled before it started" : at === "now" ? "ended now" : "ends " + taxDay(at, place.zone);
  return change(ask, ENDED, place, before, after, (key) => client().endTaxRegistration(r.id, coming ? "before its start" : at, key));
}
