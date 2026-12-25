import Link from "next/link";
import { Suspense } from "react";
import { AdminHeader, actionClass, ArrowLink, Choice, NUM, Pager, PhoneFacts, SearchBox, SectionHead, StatStrip, TABLE, Tag, TD, TH } from "@/components/admin/kit";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { loadBook, loadSample } from "@/lib/admin/business/book-reads";
import { currenciesOf, missingOf, notCompared, type Figure } from "@/lib/admin/business/definitions";
import { countText, moneyText, tenureText } from "@/lib/admin/business/format";
import { dated, filterQuery, readFilters } from "@/lib/admin/business/period";
import { revenueByStudio } from "@/lib/admin/business/studio-revenue";
import { LIFECYCLES, type LifecycleKey } from "@/lib/admin/lifecycle";
import { COUNTRIES, DEALS, DIRECTORY_SORTS, directoryHref, directoryQuery, findStudios, isAmount, lifetimeFigure, moneySort, PLAN_GROUPS, PLAN_NAMES, planGroup, SETUP, setupOf, USED, type DirectoryMoney, type DirectoryQuery, type MoneySort } from "@/lib/admin/studio-directory";
import { sortKey, sortOptions, STUDIO_SORTS } from "@/lib/admin/studio-find";
import { loadStudioListSignIns, type StudioListSignIn } from "@/lib/admin/studio-list-sign-in";
import { sampleStudioRecords } from "@/lib/admin/studio-sample";
import { loadStudios, type StudioRecord } from "@/lib/admin/studios";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { regionLabel } from "@/lib/commercial/regions";
import { OWNER_INVITE_LABELS } from "@/lib/studios/owner-invite-status";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { NotComplete } from "@/components/admin/book-state";
import { PaymentProblem, Unread } from "../studio-parts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Studios · Admin", robots: { index: false, follow: false } };

type SignIns = Promise<Map<string, StudioListSignIn>> | null;
type Money = { key: MoneySort; currency: string; currencies: string[]; revenueHref: string; rows: DirectoryMoney; sure: boolean };

async function readMoney({ sort, currency }: DirectoryQuery, now: number): Promise<Money | null> {
  const key = moneySort(sort);
  if (!key) return null;
  const filters = readFilters({ currency }, new Date(now));
  const { book } = await loadBook(filters, "lifetime");
  const currencies = [...new Set([...currenciesOf(book), currency])];
  // Constraint: dates count every currency, so every currency is searched. An incomplete row wins.
  const found = (isAmount(key) ? [currency] : currencies).flatMap((c) => revenueByStudio(book, { ...filters, currency: c })).sort((a, b) => Number(b.history === "complete") - Number(a.history === "complete"));
  const rows = new Map(found.flatMap((row) => (row.id ? [[row.id, row] as const] : [])));
  return { key, currency, currencies, revenueHref: "/admin/revenue" + filterQuery(filters, { sort }) + "#by-studio", rows, sure: !notCompared(book) && book.unread.length === 0 };
}

export default async function StudiosPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePlatformAdmin();
  const query = directoryQuery((await searchParams) ?? {});
  const sample = await loadSample();
  const { studios, unread } = sample ? { studios: sampleStudioRecords(sample), unread: [] } : await loadStudios();
  const now = sample ? Date.parse(sample.book.now) : Date.now();
  const money = await readMoney(query, now);
  const { shown, total, page, pages } = findStudios(studios, query, now, money?.rows);
  const signIns: SignIns = sample ? null : loadStudioListSignIns(createAdminClient(), shown.map((s) => s.id)).catch(() => new Map<string, StudioListSignIn>());
  const filtered = Object.entries(query).some(([name, value]) => name !== "page" && name !== "sort" && name !== "currency" && value);
  const count = (test: (s: StudioRecord) => boolean) => studios.filter(test).length;
  const state = (...keys: LifecycleKey[]) => count((s) => keys.includes(s.lifecycle.key));
  const closed = state("suspended", "archived");
  const unfinished = count((s) => setupOf(s) === "open");
  return (
    <>
      <AdminHeader title="Studios" facts={[countText(studios.length, "studio"), `${count((s) => planGroup(s) === "paid")} paying`, ...(count((s) => planGroup(s) === "past_due") > 0 ? [`${count((s) => planGroup(s) === "past_due")} past due`] : []), `${count((s) => planGroup(s) === "free")} free`, ...(sample ? ["Sample data"] : [])]}
        actions={<Link href="/admin/studios/new" className={actionClass()}>New studio</Link>} />
      <Unread what={unread} />
      <StatStrip stats={[
        { label: "Access active", value: String(state("active", "ending")), note: state("ending") > 0 ? countText(state("ending"), "studio") + " ending soon" : "None ending", tone: state("ending") > 0 ? "warn" : "muted", href: directoryHref({ status: "active" }) },
        { label: "Waiting for the owner", value: String(state("invited", "created")), note: `${state("invited")} invited`, href: directoryHref({ setup: "waiting" }) },
        { label: "Setup not finished", value: String(unfinished), note: "Services or opening hours missing", href: directoryHref({ setup: "open" }) },
        { label: "Suspended or archived", value: String(closed), note: `${state("suspended")} suspended, ${state("archived")} archived`, tone: state("suspended") > 0 ? "bad" : "muted", href: directoryHref({ status: "suspended" }) },
      ]} />
      <Search query={query} filtered={filtered} money={money} />
      <section aria-label="Studios" className="mt-6">
        <SectionHead title={filtered ? `${total} of ${countText(studios.length, "studio")}` : "All studios"} />
        {money ? (
          <p className="flex flex-wrap items-center gap-x-4 pt-3 text-sm text-fg-muted">
            <span>{isAmount(money.key) ? `Everything Hone recorded for each studio in ${money.currency}, after refunds and without tax.` : "From the subscription payments of each studio, in every currency."} Studios with nothing on record stand last.</span>
            <ArrowLink href={money.revenueHref}>See one period in Revenue</ArrowLink>
          </p>
        ) : null}
        {shown.length === 0 ? (
          filtered
            ? <EmptyState title="No studio matches" description="Change the search or a filter." action={<Link href="/admin/studios" className={actionClass("light")}>Show all studios</Link>} />
            : <EmptyState title="No studios yet" description="Create the first one and invite its owner." action={<Link href="/admin/studios/new" className={actionClass()}>New studio</Link>} />
        ) : (
          <div className="overflow-x-auto">
            <table className={cx(TABLE, money ? "min-w-[60rem]" : "min-w-[52rem]")}>
              <thead><tr>{["Studio", "Plan", "Access", "Location"].map((name) => <th key={name} scope="col" className={TH}>{name}</th>)}{money ? <th scope="col" className={cx(TH, "text-right")}>{moneyName(money)}</th> : null}<th scope="col" className={cx(TH, "text-right")}>Last activity</th></tr></thead>
              <tbody>{shown.map((s) => <Row key={s.id} studio={s} signIns={signIns} money={money} by={sortKey(query.sort)} />)}</tbody>
            </table>
          </div>
        )}
        <Pager page={page} pages={pages} href={(n) => directoryHref({ ...query, page: n })} label="Pages" />
      </section>
    </>
  );
}

const moneyName = ({ key, currency }: Money) => STUDIO_SORTS[key][0] + (isAmount(key) ? ", " + currency : "");
function moneyFigure({ key, currency, rows, sure }: Money, id: string): React.ReactNode {
  const row = rows.get(id);
  const value = lifetimeFigure(row, key);
  if (value === null) return !sure || (row && (row.history !== "complete" || (isAmount(key) && missingOf(row.lifetime[key]) > 0))) ? "Unknown" : isAmount(key) ? `None in ${currency}` : "No payment yet";
  if (typeof value === "string") return dated(value);
  const figure: Figure | null = row && isAmount(key) ? row.lifetime[key] : null;
  return figure ? <>{moneyText(value, { exact: true })}<NotComplete figure={figure} /></> : tenureText(value);
}

function Search({ query, filtered, money }: { query: DirectoryQuery; filtered: boolean; money: Money | null }) {
  const more = Boolean(query.deal || query.country || query.used || query.setup);
  return (
    <SearchBox action="/admin/studios" value={query.q} placeholder="Find a studio, owner or email" className="mt-6 grid gap-3">
      <div className={cx("grid grid-cols-2 items-end gap-3", money && isAmount(money.key) ? "lg:grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,1.7fr)_minmax(0,0.6fr)_auto]" : "lg:grid-cols-[repeat(4,minmax(0,1fr))_auto]")}>
        <Choice name="status" label="Access" value={query.status} any="Any" options={Object.entries(LIFECYCLES).map(([key, { label }]) => [key, label])} />
        <Choice name="plan" label="Subscription" value={query.plan} any="Any" options={Object.entries(PLAN_GROUPS)} />
        <Choice name="seats" label="Plan" value={query.seats} any="Any" options={Object.entries(PLAN_NAMES)} />
        <div className="col-span-2 min-w-0 lg:col-span-1"><Choice name="sort" label="Sort by" value={query.sort} options={sortOptions(DIRECTORY_SORTS)} /></div>
        {money && isAmount(money.key) ? <Choice name="currency" label="Amounts in" value={money.currency} options={money.currencies.map((c) => [c, c])} /> : null}
        <div className="col-span-2 flex items-center gap-2 lg:col-span-1">
          <button type="submit" className={actionClass("light", "px-5")}>Apply</button>
          {filtered ? <Link href="/admin/studios" className={cx("inline-flex min-h-[44px] items-center rounded-sm px-2 text-sm font-bold text-fg-muted hover:text-fg", FOCUS_RING)}>Clear</Link> : null}
        </div>
      </div>
      <details open={more}>
        <summary className={cx("flex min-h-[44px] w-fit cursor-pointer items-center rounded-sm text-sm font-bold text-fg-muted hover:text-fg sm:min-h-8", FOCUS_RING)}>More filters</summary>
        <div className="grid grid-cols-2 gap-3 pt-2 lg:grid-cols-4">
          <Choice name="deal" label="Arrangement" value={query.deal} any="Any" options={Object.entries(DEALS)} />
          <Choice name="country" label="Country" value={query.country} any="Any" options={Object.entries(COUNTRIES)} />
          <Choice name="used" label="Last activity" value={query.used} any="Any" options={Object.entries(USED)} />
          <Choice name="setup" label="Setup" value={query.setup} any="Any" options={Object.entries(SETUP)} />
        </div>
      </details>
    </SearchBox>
  );
}

function Row({ studio: s, signIns, money, by }: { studio: StudioRecord; signIns: SignIns; money: Money | null; by: ReturnType<typeof sortKey> }) {
  const { label, tone } = LIFECYCLES[s.lifecycle.key];
  const country = s.country === "CA" || s.country === "US" ? s.country : null;
  return (
    <tr className="group/row relative align-top">
      <th scope="row" className={cx(TD, "text-left font-normal")}>
        <Link href={`/admin/studios/${s.id}`} className={cx("rounded-sm text-base font-bold after:absolute after:inset-0 group-hover/row:text-success-fg", FOCUS_RING)}>{s.name}</Link>
        <span className="block break-words text-sm text-fg-muted">{s.ownerName ? `${s.ownerName}, ${s.ownerEmail}` : s.ownerEmail}</span>
        {by === "added" ? <span className="block text-sm text-fg-muted">Added {dated(s.createdAt)}</span> : null}
        {money ? <PhoneFacts facts={[[moneyName(money), moneyFigure(money, s.id)]]} /> : by === "activity" ? <PhoneFacts facts={[["Last activity", activityText(s)]]} /> : null}
      </th>
      <td className={TD}><span className="block pb-1">{s.kind.label}</span><PaymentProblem subscription={s.subscription} /></td>
      <td className={TD}><Tag tone={tone}>{label}</Tag><StatusNote studio={s} /></td>
      <td className={TD}>{country ? <>{s.region ? regionLabel(country, s.region) : COUNTRIES[country]}<span className="block text-sm text-fg-muted">{COUNTRIES[country]}</span></> : <span className="text-fg-muted">Not known</span>}</td>
      {money ? <td className={cx(TD, NUM, "whitespace-nowrap")}>{moneyFigure(money, s.id)}</td> : null}
      <td className={cx(TD, "whitespace-nowrap text-right text-sm text-fg-muted")}>
        <span className="block">{activityText(s)}</span>
        {s.joined ? null : <span className="block">Created {dated(s.createdAt)}</span>}
        {s.joined && signIns ? <Suspense fallback={<span className="block">Loading…</span>}><SignIn id={s.id} signIns={signIns} /></Suspense> : null}
      </td>
    </tr>
  );
}

const STOPS: Partial<Record<LifecycleKey, string>> = { ended: "New bookings stopped", paused: "Unpaid, new bookings stopped", suspended: "Since", archived: "Since" };
function StatusNote({ studio: { lifecycle, joined, invite, invitedUntil, missing } }: { studio: StudioRecord }) {
  const note = lifecycle.key === "unpaid" ? "Opens with the first payment" : lifecycle.stopsAt ? <>{STOPS[lifecycle.key] ?? "New bookings stop"} <FormattedDateTime iso={lifecycle.stopsAt} format="date" /></>
    : !joined ? (invitedUntil ? <>Until <FormattedDateTime iso={invitedUntil} format="date" /></> : invite === "none" ? "Not invited" : `Invitation ${OWNER_INVITE_LABELS[invite].toLowerCase()}`)
    : missing.length > 0 ? `No ${missing.join(", no ")}` : null;
  return note ? <span className="block pt-1 text-sm text-fg-muted">{note}</span> : null;
}

const activityText = ({ lastActivityAt: at }: StudioRecord) => (at === "unknown" ? "Last activity unknown" : at ? dated(at) : "No activity yet");

async function SignIn({ id, signIns }: { id: string; signIns: NonNullable<SignIns> }) {
  const signIn = (await signIns).get(id);
  const text = signIn?.state === "signed_in" ? <>Signed in <FormattedDateTime iso={signIn.at} format="date" /></>
    : signIn?.state === "never_signed_in" ? "Never signed in" : signIn?.state === "no_active_accounts" ? "No active account" : "Last sign-in unknown";
  return <span className="block">{text}</span>;
}
