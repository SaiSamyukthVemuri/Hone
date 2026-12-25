import type { ReactNode } from "react";
import Link from "next/link";
import { AdminHeader, ArrowLink, Meaning, NUM, Pager, SearchBox, StatStrip, TABLE, Tabs, Tag, TD, TH } from "@/components/admin/kit";
import { BookState, usersNote } from "@/components/admin/book-state";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { eligibleOf, historyUnknown, standingAt, subscriptionRows, usersOf, type Book, type StudioRole } from "@/lib/admin/business/definitions";
import { countText } from "@/lib/admin/business/format";
import { dayOf, endOfDay, filterQuery, fullDay, shortDay, type Filters } from "@/lib/admin/business/period";
import { PAGE_ROWS } from "@/lib/admin/business/transactions";
import { STUDIO_GROUPS, studioUse, type UsersQuery } from "@/lib/admin/business/studio-use";

const ROLE: Record<StudioRole, string> = { owner: "Owners", practitioner: "Practitioners", receptionist: "Receptionists" };
export type UsersProps = { book: Book; sampleMissing: boolean; filters: Filters; query: UsersQuery; controls: ReactNode; compare: ReactNode; loadSample: ReactNode };

export function UsersView({ book, sampleMissing, filters, query, controls, compare, loadSample }: UsersProps) {
  const { period } = filters;
  const eligible = eligibleOf(subscriptionRows(book, standingAt(book, endOfDay(period.to))));
  const users = usersOf(book, eligible);
  const unknown = historyUnknown(book);
  const all = studioUse(book, eligible, period);
  const words = query.q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = all.filter((s) => s.groups.includes(query.show) && words.every((word) => s.studio.name.toLowerCase().includes(word)));
  const show = query.show === "all" ? undefined : query.show;
  const href = (over: Record<string, string | undefined>) => "/admin/users" + filterQuery(filters, { show, q: query.q || undefined, ...over }) + "#studios";
  const pages = Math.max(1, Math.ceil(list.length / PAGE_ROWS));
  const page = Math.min(query.page, pages);
  const sample = book.mode === "sample";
  return (
    <>
      <AdminHeader title="Studio users" facts={[fullDay(period.to), ...(unknown ? [] : [countText(eligible.length, "studio")])]} actions={controls} />
      <BookState book={book} sampleMissing={sampleMissing} compare={compare} loadSample={loadSample} />
      <StatStrip stats={[
        { label: "Studio users", value: users ? String(users.total) : "Unknown", ...(users ? { note: `${users.active} active in 30 days`, tone: "good" as const } : usersNote(book)) },
        ...(["owner", "practitioner", "receptionist"] as const).map((role) => {
          const part = usersOf(book, eligible, role);
          return { label: ROLE[role], value: part ? String(part.total) : "Unknown", ...(part ? { note: `${part.active} active in 30 days` } : { note: usersNote(book).note }) };
        }),
      ]} />
      <section id="studios" aria-label="Studios" className="mt-6 scroll-mt-4">
        <div className="flex flex-wrap-reverse items-start justify-between gap-x-6 gap-y-2 border-b-2 border-line">
          <Tabs label="Studios" tabs={Object.entries(STUDIO_GROUPS).map(([key, label]) => ({ key, label, here: key === query.show, href: href({ show: key === "all" ? undefined : key, page: undefined }),
            count: unknown || (!book.people && (key === "active" || key === "inactive")) ? null : all.filter((s) => s.groups.includes(key as UsersQuery["show"])).length }))} />
          <SearchBox action="/admin/users#studios" value={query.q} placeholder="Find a studio" className="mb-2 w-full sm:w-[17.125rem]" kept={Object.fromEntries(new URLSearchParams(filterQuery(filters, { show })))} />
        </div>
        {!book.people ? <p className="py-6 text-[0.9375rem] text-fg-muted">The people in studios could not be read.</p> : list.length === 0 ? <p className="py-6 text-[0.9375rem] text-fg-muted">{query.q ? "No studio here has this name." : unknown ? `Unknown. ${usersNote(book).note}.` : "No studios here."}</p> : (
          <div role="region" aria-label="Studios table" tabIndex={0} className={cx("overflow-x-auto", FOCUS_RING)}>
            <table className={cx(TABLE, "min-w-[46rem]")}>
              <thead><tr><th scope="col" className={TH}>Studio</th><th scope="col" className={TH}>Access</th>{[...Object.values(ROLE), "Active"].map((h) => <th key={h} scope="col" className={cx(TH, "text-right")}>{h}</th>)}<th scope="col" className={cx(TH, "pl-8")}>Last used</th></tr></thead>
              <tbody>{list.slice((page - 1) * PAGE_ROWS, page * PAGE_ROWS).map((s) => (
                <tr key={s.studio.id} className="relative">
                  <th scope="row" className={cx(TD, "text-left font-bold")}>{sample ? s.studio.name : <Link href={"/admin/studios/" + s.studio.id} className={cx("rounded-sm hover:underline", FOCUS_RING)}>{s.studio.name}</Link>}</th>
                  <td className={TD}><Tag tone={s.groups.includes("paying") ? "success" : "neutral"}>{s.groups.includes("paying") ? "Paying" : s.groups.includes("free") ? "Free" : "Payment failed"}</Tag></td>
                  {(["owner", "practitioner", "receptionist"] as const).map((role) => <td key={role} className={cx(TD, NUM)}>{s.roles[role]}</td>)}
                  <td className={cx(TD, NUM)}>{s.active}</td>
                  <td className={cx(TD, "whitespace-nowrap pl-8 text-fg-muted")}>{s.lastUsedAt ? shortDay(dayOf(s.lastUsedAt)) : "Not yet"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <Pager page={page} pages={pages} href={(n) => href({ page: n > 1 ? String(n) : undefined })} label="Pages of studios" />
      </section>
      <p className="mt-4"><ArrowLink href={"/admin/subscriptions" + filterQuery(filters)}>See what they pay</ArrowLink></p>
      <Meaning terms={[
        ["Studio users", "People with an active place in a studio that can use Hone. Someone in two studios counts once, in the highest role, so the studios below can add up to more."],
        ["Active", "Signed in or used Hone in the last 30 days."],
        ["Inactive studio", "Nobody in the studio used Hone in the last 30 days."],
        ["New", "The studio was made inside the chosen period."],
      ]} />
    </>
  );
}
