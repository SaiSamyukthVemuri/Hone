import type { ReactNode } from "react";
import Link from "next/link";
import { AdminHeader, ArrowLink, Meaning, NUM, Pager, SearchBox, StatStrip, TABLE, Tabs, Tag, TD, TH } from "@/components/admin/kit";
import { BookState, StudioCounts, USERS_UNREAD } from "@/components/admin/book-state";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { eligibleOf, historyUnknown, standingAt, studiosAt, subscriptionRows, usersOf, type Book, type StudioRole } from "@/lib/admin/business/definitions";
import type { SampleGap } from "@/lib/admin/business/book-reads";
import { countText } from "@/lib/admin/business/format";
import { dayOf, endOfDay, filterQuery, fullDay, shortDay, type Filters } from "@/lib/admin/business/period";
import { PAGE_ROWS } from "@/lib/admin/business/transactions";
import { matches } from "@/lib/admin/studio-find";
import { STUDIO_GROUPS, STUDIO_KINDS, peopleByKind, studioUse, type StudioKind, type UsersQuery } from "@/lib/admin/business/studio-use";

const ROLE: Record<StudioRole, string> = { owner: "Owners", practitioner: "Practitioners", receptionist: "Receptionists" };
export type UsersProps = { book: Book; sampleGap: SampleGap; filters: Filters; query: UsersQuery; controls: ReactNode; compare: ReactNode; loadSample: ReactNode };

export function UsersView({ book, sampleGap, filters, query, controls, compare, loadSample }: UsersProps) {
  const { period } = filters;
  const before = endOfDay(period.to);
  const studios = studiosAt(book, before);
  const at = standingAt(book, before);
  const users = usersOf(book, studios);
  const all = studioUse(book, studios, at, period);
  const byKind = peopleByKind(book, all);
  const counts = Object.fromEntries(Object.keys(STUDIO_GROUPS).map((key) => [key, all.filter((s) => s.groups.includes(key as UsersQuery["show"])).length])) as Record<UsersQuery["show"], number>;
  const list = all.filter((s) => s.groups.includes(query.show) && matches(s.studio.name, query.q));
  const show = query.show === "all" ? undefined : query.show;
  const href = (over: Record<string, string | undefined>) => "/admin/users" + filterQuery(filters, { show, q: query.q || undefined, ...over }) + "#studios";
  const pages = Math.max(1, Math.ceil(list.length / PAGE_ROWS));
  const page = Math.min(query.page, pages);
  const sample = book.mode === "sample";
  return (
    <>
      <AdminHeader title="Studio users" facts={[fullDay(period.to), countText(studios.length, "studio")]} actions={controls} />
      <BookState book={book} sampleGap={sampleGap} compare={compare} loadSample={loadSample} />
      <StatStrip stats={[
        { label: "Studio users", value: users ? String(users.total) : "Unknown", ...(users ? { note: `${users.active} active in 30 days`, tone: "good" as const } : USERS_UNREAD) },
        ...(["owner", "practitioner", "receptionist"] as const).map((role) => {
          const part = usersOf(book, studios, role);
          return { label: ROLE[role], value: part ? String(part.total) : "Unknown", ...(part ? { note: `${part.active} active in 30 days` } : { note: USERS_UNREAD.note }) };
        }),
      ]} />
      <StudioCounts withAccess={historyUnknown(book) ? null : eligibleOf(subscriptionRows(book, at)).length} all={studios.length} />
      {byKind && <p className="mt-1 text-[0.8125rem] leading-5 text-fg-muted">People by group of studio: {(Object.keys(STUDIO_KINDS) as StudioKind[]).map((kind) => `${STUDIO_KINDS[kind].label} ${byKind[kind]}`).join(", ")}.</p>}
      <section id="studios" aria-label="Studios" className="mt-6 scroll-mt-4">
        <div className="flex flex-wrap-reverse items-start justify-between gap-x-6 gap-y-2 border-b-2 border-line">
          <Tabs label="Studios" tabs={Object.entries(STUDIO_GROUPS).filter(([key]) => key !== "other" || counts.other > 0 || query.show === "other").map(([key, label]) => ({ key, label, here: key === query.show, href: href({ show: key === "all" ? undefined : key, page: undefined }),
            count: !book.people && key !== "all" && key !== "new" ? null : counts[key as UsersQuery["show"]] }))} />
          <SearchBox action="/admin/users#studios" value={query.q} placeholder="Find a studio" className="mb-2 w-full sm:w-[22rem]" kept={Object.fromEntries(new URLSearchParams(filterQuery(filters, { show })))} />
        </div>
        <p className="pt-3 text-[0.8125rem] leading-5 text-fg-muted">{query.show in STUDIO_KINDS ? STUDIO_KINDS[query.show as keyof typeof STUDIO_KINDS].means : "Every studio is in one group: Paid, Complimentary, Legacy, Inactive or None of these. Together they are all studios."}</p>
        {!book.people ? <p className="py-6 text-[0.9375rem] text-fg-muted">The people in studios could not be read.</p> : list.length === 0 ? <p className="py-6 text-[0.9375rem] text-fg-muted">{query.q ? "No studio here has this name." : "No studios here."}</p> : (
          <div role="region" aria-label="Studios table" tabIndex={0} className={cx("overflow-x-auto", FOCUS_RING)}>
            <table className={cx(TABLE, "min-w-[46rem]")}>
              <thead><tr><th scope="col" className={TH}>Studio</th><th scope="col" className={TH}>Access</th>{[...Object.values(ROLE), "Active"].map((h) => <th key={h} scope="col" className={cx(TH, "text-right")}>{h}</th>)}<th scope="col" className={cx(TH, "pl-8")}>Last used</th></tr></thead>
              <tbody>{list.slice((page - 1) * PAGE_ROWS, page * PAGE_ROWS).map((s) => (
                <tr key={s.studio.id} className="relative">
                  <th scope="row" className={cx(TD, "text-left font-bold")}>{sample ? s.studio.name : <Link href={"/admin/studios/" + s.studio.id} className={cx("rounded-sm hover:underline", FOCUS_RING)}>{s.studio.name}</Link>}</th>
                  <td className={TD}><Tag tone={STUDIO_KINDS[s.kind].tone}>{STUDIO_KINDS[s.kind].label}</Tag>{s.note ? <span className="block pt-1 text-[0.8125rem] leading-5 text-fg-muted">{s.note}</span> : null}</td>
                  {(["owner", "practitioner", "receptionist"] as const).map((role) => <td key={role} className={cx(TD, NUM)}>{s.roles[role]}</td>)}
                  <td className={cx(TD, NUM)}>{s.active}</td>
                  <td className={cx(TD, "whitespace-nowrap pl-8 text-fg-muted")}>{s.lastUsedAt ? shortDay(dayOf(s.lastUsedAt)) : s.lastUsedUnread ? "Could not be read" : "Not yet"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <Pager page={page} pages={pages} href={(n) => href({ page: n > 1 ? String(n) : undefined })} label="Pages of studios" />
      </section>
      <p className="mt-4"><ArrowLink href={"/admin/subscriptions" + filterQuery(filters)}>See what they pay</ArrowLink></p>
      <Meaning terms={[
        ["Studio users", "People with a place in any studio, with or without a subscription, also when it is suspended or archived. Someone in two studios counts once, in the highest role, so the studios below can add up to more. In the groups that person counts as Inactive only when no other studio is in another group."],
        ...Object.values(STUDIO_KINDS).map(({ label, means }): [string, string] => [label, means]),
        ["Active", "Signed in or used Hone in the last 30 days."],
        ["Used in 30 days", "Somebody in the studio used Hone. The studio is in one of the groups above too."],
        ["A past period", "The subscription is the one of its last day. Agreements, suspensions and last use are those of today."],
        ["New", "The studio was made inside the chosen period."],
      ]} />
    </>
  );
}
