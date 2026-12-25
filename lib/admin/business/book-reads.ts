import "server-only";
import { cache } from "react";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { fetchAllRows } from "@/lib/export/paginate";
import { dbErrorCode } from "@/lib/logging/error-class";
import { onSyntheticKappa } from "@/lib/sms/kappa-simulation";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { closedAs } from "../lifecycle";
import { groundOf, planGroup } from "../studio-directory";
import { loadStudios, type StudioRecord } from "../studios";
import { readClosedPeople, type ClosedPersonRow } from "./closed-people";
import type { Access, Book, BookStudio, Comparison, MoneyEntry, MoneyKind, Person, StripeCost, StudioRole, SubscriptionChange, SubscriptionState, TaxPart } from "./definitions";
import { shiftMonths, startOfDay, type Filters, type View } from "./period";
import { sampleFromRows, SAMPLE_NOW, type Sample, type SampleRow } from "./sample";
import { sampleState } from "./sample-switch";

type Admin = ReturnType<typeof createAdminClient>;
// Constraint: with a gap the real records are shown, and the page says so.
export type SampleGap = "missing" | "unreadable" | null;
export type LoadedBook = { book: Book; sample: Sample | null; sampleGap: SampleGap };

async function rows<Row>(name: string, unread: string[], read: () => Promise<{ data: Row[] | null; error: unknown }>): Promise<Row[]> {
  let reason: unknown = null;
  try {
    const { data, error } = await read();
    if (data) return data;
    reason = error;
  } catch (error) {
    reason = error;
  }
  if (!unread.includes(name)) unread.push(name);
  console.error(JSON.stringify({ event: "admin_business_read_failed", read: name, reason: dbErrorCode(reason), timestamp: new Date().toISOString() }));
  return [];
}

type MoneyRow = { id: number; kind: MoneyKind | "stripe_fee"; source_id: string; studio_id: string | null; invoice_id: string; currency: string; total_cents: number; tax_cents: number | null; taxes: TaxPart[]; tax_off: boolean; happened_at: string };
type FeeRow = { id: string; studio_id: string; currency: string; created_at: string; platform_fee_cents: number; platform_fee_refunded_cents: number | null; platform_fee_checked_at: string | null };
type ChangeRow = { id: number; studio_id: string; state: SubscriptionState; plan: "solo" | "studio"; monthly_cents: number | null; currency: string; ends_at: string | null; changed_at: string };
type PersonRow = { id: string; studio_id: string; person: string; role: StudioRole; joined_at: string; last_used_at: string | null };

const iso = (at: string) => new Date(at).toISOString();

// Security: only the fee Hone took leaves this read; what the client paid the studio is never selected.
function feeEntries(row: FeeRow): MoneyEntry[] {
  const base = { source: "platform_fee" as const, studioId: row.studio_id, at: iso(row.created_at), currency: row.currency.toUpperCase(), taxCents: 0, taxes: [], taxOff: false, record: row.id };
  const known = row.platform_fee_checked_at !== null;
  const back = known ? row.platform_fee_refunded_cents ?? 0 : 0;
  return [
    { ...base, id: "fee-" + row.id, kind: "payment", totalCents: row.platform_fee_cents, settled: known },
    ...(back > 0 ? [{ ...base, id: "fee-back-" + row.id, kind: "refund" as const, totalCents: back, settled: true }] : []),
  ];
}

async function compared(admin: Admin, live: boolean): Promise<Comparison> {
  const syncs = () => admin.from("hone_money_syncs").select("ok, covers_from, finished_at").eq("live", live);
  const [last, lastGood] = await Promise.all([
    syncs().order("id", { ascending: false }).limit(1), syncs().eq("ok", true).order("id", { ascending: false }).limit(1)]);
  if (last.error || lastGood.error) return { state: "failed", at: null, coversFrom: null };
  const good = lastGood.data[0];
  return { state: last.data[0]?.ok === false ? "failed" : good ? "ok" : "never", at: good ? iso(good.finished_at) : null, coversFrom: good ? iso(good.covers_from) : null };
}

export async function loadComparison(): Promise<Comparison> {
  await requirePlatformAdmin();
  return compared(createAdminClient(), !onSyntheticKappa());
}

function accessOf(studio: StudioRecord): Access {
  if (studio.kind.key === "internal") return "internal";
  if (studio.subscription && studio.subscription !== "unknown" && studio.subscription.decides) return "subscription";
  return planGroup(studio) === "free" && studio.joined ? "free" : "none";
}

async function realBook(since: number): Promise<Book> {
  const { studios, unread: studioGaps } = await loadStudios();
  const admin = createAdminClient();
  const live = !onSyntheticKappa();
  const from = new Date(since).toISOString();
  const unread: string[] = studioGaps.includes("subscriptions") ? ["subscriptions"] : [];
  const all = <Row>(name: string, key: keyof Row & string, page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) =>
    rows<Row>(name, unread, () => fetchAllRows<Row>(async (a, b) => { const r = await page(a, b); return { data: r.data as Row[] | null, error: r.error }; }, { rowKey: (row) => String(row[key]) }));
  const [money, fees, changes, openPeople, closedPeople, paidUntil, state] = await Promise.all([
    all<MoneyRow>("money", "id", (a, b) => admin.rpc("hone_business_money", { p_live: live, p_since: from }).order("id").range(a, b)),
    all<FeeRow>("money", "id", (a, b) => admin.from("payment_charge_attempts").select("id, studio_id, currency, created_at, platform_fee_cents, platform_fee_refunded_cents, platform_fee_checked_at")
      .eq("stripe_livemode", live).eq("status", "succeeded").not("platform_fee_cents", "is", null).gte("created_at", from).order("id").range(a, b)),
    all<ChangeRow>("subscriptions", "id", (a, b) => admin.from("hone_subscription_changes").select("id, studio_id, state, plan, monthly_cents:price_minor, currency:price_currency, ends_at, changed_at").order("id").range(a, b)),
    all<PersonRow>("people", "id", (a, b) => admin.rpc("hone_business_people").order("id").range(a, b)),
    rows<ClosedPersonRow>("people", unread, () => readClosedPeople(admin)),
    all<{ studio_id: string; paid_until: string | null }>("renewal dates", "studio_id", (a, b) => admin.rpc("hone_business_paid_until").order("studio_id").range(a, b)),
    compared(admin, live),
  ]);
  const until = new Map(paidUntil.map((row) => [row.studio_id, row.paid_until]));
  const paying = new Set(studios.filter((s) => s.subscription && s.subscription !== "unknown" && s.subscription.status === "active").map((s) => s.id));
  return {
    now: new Date().toISOString(), mode: live ? "live" : "test", unread,
    entries: [
      ...money.filter((row) => row.kind !== "stripe_fee").map((row): MoneyEntry => ({
        id: row.source_id + ":" + row.kind, kind: row.kind as MoneyKind, source: "subscription", studioId: row.studio_id, at: iso(row.happened_at), currency: row.currency.toUpperCase(),
        totalCents: Number(row.total_cents), taxCents: row.tax_cents === null ? null : Number(row.tax_cents), taxes: row.taxes, taxOff: row.tax_off, record: row.invoice_id, settled: true,
      })),
      ...fees.flatMap(feeEntries),
    ],
    costs: money.filter((row) => row.kind === "stripe_fee").map((row): StripeCost => ({ at: iso(row.happened_at), currency: row.currency.toUpperCase(), cents: Number(row.total_cents) })),
    changes: changes.map((row): SubscriptionChange => ({ studioId: row.studio_id, at: iso(row.changed_at), state: row.state, plan: row.plan, monthlyCents: row.monthly_cents, currency: row.currency.toUpperCase(), endsAt: row.ends_at && iso(row.ends_at) })),
    studios: studios.map((s): BookStudio => ({
      id: s.id, name: s.name, access: accessOf(s), grandfathered: s.kind.key === "grandfathered", trialUntil: s.kind.key === "free_until" && !closedAs(s.lifecycle) ? s.lifecycle.stopsAt : null, country: null, region: null, createdAt: iso(s.createdAt),
      lastActivityAt: s.lastActivityAt, ground: groundOf(s, !studioGaps.includes("suspensions")),
      renewsAt: paying.has(s.id) && until.get(s.id) ? iso(until.get(s.id)!) : null, subscription: s.subscription && s.subscription !== "unknown" ? s.subscription.subscription : null,
    })),
    people: unread.includes("people") ? null : [...openPeople.map((row) => ({ ...row, last_used_unread: false })), ...closedPeople].map((row): Person => ({
      key: row.person, studioId: row.studio_id, role: row.role, joinedAt: iso(row.joined_at), lastUsedAt: row.last_used_at && iso(row.last_used_at), ...(row.last_used_unread ? { lastUsedUnread: true as const } : {}),
    })),
    compared: state,
  };
}

const readSample = cache(async (): Promise<{ sample: Sample | null; gap: SampleGap }> => {
  const { on, chosen } = await sampleState();
  if (!on) return { sample: null, gap: null };
  const admin = createAdminClient();
  const { data, error } = await fetchAllRows<SampleRow>(async (a, b) => await admin.from("hone_sample_rows").select("kind, id, body").order("kind").order("id").range(a, b), { rowKey: (row) => row.kind + row.id });
  if (!data) {
    console.error(JSON.stringify({ event: "admin_sample_read_failed", reason: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return { sample: null, gap: "unreadable" };
  }
  const sample = sampleFromRows(data);
  return { sample, gap: sample || !chosen ? null : "missing" };
});

const load = cache(async (since: number): Promise<LoadedBook> => {
  await requirePlatformAdmin();
  const { sample, gap } = await readSample();
  return { book: sample ? sample.book : await realBook(since), sample, sampleGap: gap };
});

export async function pageClock(): Promise<Date> {
  await requirePlatformAdmin();
  return (await readSample()).sample ? new Date(SAMPLE_NOW) : new Date();
}

export function loadBook({ period }: Filters, view: View | "lifetime" = "period"): Promise<LoadedBook> {
  if (view === "lifetime") return load(0);
  const first = view === "years" ? String(Number(period.to.slice(0, 4)) - 4) + "-01-01" : view === "months" ? shiftMonths(period.to.slice(0, 7) + "-01", -11) : period.from;
  const from = [first, period.before.from].sort()[0]!;
  return load(startOfDay(from));
}
export const loadSample = async (): Promise<Sample | null> => (await readSample()).sample;
// Constraint: "on" only while made-up studios are really shown.
export async function sampleShown(): Promise<"on" | "off" | "missing" | "unreadable"> {
  await requirePlatformAdmin();
  const { sample, gap } = await readSample();
  return gap ?? (sample ? "on" : "off");
}
