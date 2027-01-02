import Link from "next/link";
import { Suspense } from "react";
import { PendingGetForm } from "@/components/pending-get-form";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { buttonClasses } from "@/components/ui/button";
import { COVER_LINK, INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { LIFECYCLES, type LifecycleKey } from "@/lib/admin/lifecycle";
import { directoryHref, directoryQuery, findStudios, PLAN_GROUPS, SORTS, type DirectoryQuery } from "@/lib/admin/studio-directory";
import { loadStudioListSignIns, type StudioListSignIn } from "@/lib/admin/studio-list-sign-in";
import { loadStudios, type StudioRecord } from "@/lib/admin/studios";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { OWNER_INVITE_LABELS } from "@/lib/studios/owner-invite-status";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { LifecycleLabel, LIST, PaymentProblem, Unread } from "../studio-parts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Studios · Admin", robots: { index: false, follow: false } };

const ROW = cx("relative grid gap-x-6 gap-y-1 px-4 py-3 text-sm sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_minmax(0,1.2fr)]", INTERACTIVE_ROW);

export default async function StudiosPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePlatformAdmin();
  const query = directoryQuery((await searchParams) ?? {});
  const { studios, unread } = await loadStudios();
  const { shown, total, page, pages } = findStudios(studios, query);
  const signIns = loadStudioListSignIns(createAdminClient(), shown.map((s) => s.id)).catch(() => new Map<string, StudioListSignIn>());
  const filtered = Boolean(query.q || query.status || query.plan);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Studios" description={filtered ? `${total} of ${studios.length}` : `${studios.length} in total`} />
      <Unread what={unread} />
      <Search query={query} filtered={filtered} />
      {shown.length === 0 ? (
        filtered
          ? <EmptyState title="No studio matches" description="Change the search or a filter." action={<Link href="/admin/studios" className={buttonClasses()}>Show all studios</Link>} />
          : <EmptyState title="No studios yet" description="Create the first one and invite its owner." action={<Link href="/admin/studios/new" className={buttonClasses({ variant: "primary" })}>New studio</Link>} />
      ) : (
        <ul className={LIST}>
          {shown.map((s) => <Row key={s.id} studio={s} signIns={signIns} />)}
        </ul>
      )}
      {pages > 1 ? (
        <nav aria-label="Pages" className="flex items-center gap-3 text-sm">
          {page > 1 ? <Link href={directoryHref({ ...query, page: page - 1 })} className={buttonClasses({ size: "sm" })}>Previous</Link> : null}
          <span className="tabular-nums text-fg-muted">Page {page} of {pages}</span>
          {page < pages ? <Link href={directoryHref({ ...query, page: page + 1 })} className={buttonClasses({ size: "sm" })}>Next</Link> : null}
        </nav>
      ) : null}
    </div>
  );
}

function Search({ query, filtered }: { query: DirectoryQuery; filtered: boolean }) {
  return (
    <PendingGetForm native action="/admin/studios" role="search" className="grid grid-cols-2 items-end gap-3 lg:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))_auto]">
      <FieldLabel label="Search" className="col-span-2 lg:col-span-1">
        <input type="search" name="q" defaultValue={query.q} maxLength={100} placeholder="Studio, owner or email" className={fieldControlClass()} />
      </FieldLabel>
      <Choice name="status" label="Status" value={query.status} any="Any status" options={Object.entries(LIFECYCLES).map(([key, { label }]) => [key, label])} />
      <Choice name="plan" label="Plan" value={query.plan} any="Any plan" options={Object.entries(PLAN_GROUPS)} />
      <Choice name="sort" label="Sort by" value={query.sort} options={Object.entries(SORTS)} />
      <div className="flex items-center gap-2">
        <button type="submit" className={buttonClasses()}>Search</button>
        {filtered ? <Link href="/admin/studios" className={buttonClasses({ variant: "quiet" })}>Clear</Link> : null}
      </div>
    </PendingGetForm>
  );
}

function Choice({ name, label, value, any, options }: { name: string; label: string; value: string | null; any?: string; options: [string, string][] }) {
  return (
    <FieldLabel label={label}>
      <select name={name} defaultValue={value ?? ""} className={fieldControlClass()}>
        {any ? <option value="">{any}</option> : null}
        {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
    </FieldLabel>
  );
}

function Row({ studio: s, signIns }: { studio: StudioRecord; signIns: Promise<Map<string, StudioListSignIn>> }) {
  return (
    <li className={ROW}>
      <span className="min-w-0">
        <Link href={`/admin/studios/${s.id}`} prefetch={false} className={cx("block truncate font-medium", COVER_LINK)}>{s.name}</Link>
        <span className="block truncate text-fg-muted">{s.ownerName ? `${s.ownerName}, ${s.ownerEmail}` : s.ownerEmail}</span>
      </span>
      <span className="flex min-w-0 flex-wrap content-start items-center gap-x-2 gap-y-1"><span>{s.kind.label}</span><PaymentProblem subscription={s.subscription} /></span>
      <span className="flex min-w-0 flex-col items-start gap-1"><LifecycleLabel lifecycle={s.lifecycle} /><StatusNote studio={s} /></span>
      <span className="min-w-0 text-fg-muted">
        <span className="block"><LastWork studio={s} /></span>
        {s.joined ? <Suspense fallback={<span className="block">Loading…</span>}><SignIn id={s.id} signIns={signIns} /></Suspense> : null}
      </span>
    </li>
  );
}

const STOPS: Partial<Record<LifecycleKey, string>> = { ended: "New bookings stopped", paused: "Unpaid, new bookings stopped" };
function StatusNote({ studio: { lifecycle, joined, invite, invitedUntil, missing } }: { studio: StudioRecord }) {
  const note = lifecycle.stopsAt ? <>{STOPS[lifecycle.key] ?? "New bookings stop"} <FormattedDateTime iso={lifecycle.stopsAt} format="date" /></>
    : !joined ? (invitedUntil ? <>Until <FormattedDateTime iso={invitedUntil} format="date" /></> : invite === "none" ? "Not invited" : `Invitation ${OWNER_INVITE_LABELS[invite].toLowerCase()}`)
    : missing.length > 0 ? `No ${missing.join(", no ")}` : null;
  return note ? <span className="text-fg-muted">{note}</span> : null;
}

function LastWork({ studio: { joined, createdAt, lastActivityAt } }: { studio: StudioRecord }) {
  if (!joined) return <>Created <FormattedDateTime iso={createdAt} format="date" /></>;
  if (lastActivityAt === "unknown") return "Last work unknown";
  return lastActivityAt ? <>Last work <FormattedDateTime iso={lastActivityAt} format="date" /></> : "No work yet";
}

async function SignIn({ id, signIns }: { id: string; signIns: Promise<Map<string, StudioListSignIn>> }) {
  const signIn = (await signIns).get(id);
  const text = signIn?.state === "signed_in" ? <>Signed in <FormattedDateTime iso={signIn.at} format="date" /></>
    : signIn?.state === "never_signed_in" ? "Never signed in" : signIn?.state === "no_active_accounts" ? "No active account" : "Last sign-in unknown";
  return <span className="block">{text}</span>;
}
