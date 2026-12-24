import Link from "next/link";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { formatLocalDateLabel } from "@/lib/booking/tz";
import type { Review } from "@/lib/commissions/engine";
import { loadClientNames } from "@/lib/commissions/server";
import { COMMISSION_SETTINGS_PATH, COMMISSIONS_PATH, REVIEW_COPY } from "@/lib/commissions/words";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { loadOwnerPage } from "../load";
import { OwnerOnly, Section } from "../parts";
import { PeopleReview, type ReviewVisit } from "./PeopleReview";

export const dynamic = "force-dynamic";
export const metadata = { title: "Visits that need an answer" };

const PAGE = 50;

export default async function ReviewPage({ searchParams }: { searchParams: Promise<{ visit?: string | string[] }> }) {
  const page = await loadOwnerPage(await requirePractitionerWithStudio());
  if (!page) return <OwnerOnly />;
  const { studio, source, book, team, names } = page;
  const asked = (await searchParams).visit;
  const one = typeof asked === "string" ? source.visits.find((v) => v.id === asked) : undefined;
  const visits = new Map(source.visits.map((v) => [v.id, v]));
  const seen = new Set<string>();
  const reviews = one ? [] : book.reviews.filter((r) => { const k = `${r.visit}${r.practitioner ?? ""}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => ((visits.get(a.visit)?.at ?? "") < (visits.get(b.visit)?.at ?? "") ? -1 : 1));
  const people = reviews.filter((r) => REVIEW_COPY[r.reason].fix === "people");
  const others = reviews.filter((r) => REVIEW_COPY[r.reason].fix !== "people");
  const clients = await loadClientNames(studio.id, [one?.client_id ?? null, ...[...people.slice(0, PAGE), ...others.slice(0, PAGE)].map((r) => visits.get(r.visit)?.client_id ?? null)]);
  const row = (id: string, reason: string | null): ReviewVisit => {
    const v = visits.get(id)!;
    return { visit: v, client: v.client_id ? clients.get(v.client_id) ?? null : null, day: formatLocalDateLabel(v.on), reason, held: book.held.has(id) };
  };
  const shared = { team: team.filter((p) => p.active || source.visits.some((v) => v.booked === p.id)).map(({ id, name }) => ({ id, name })), agreements: source.agreements, currency: source.currency };

  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link href={COMMISSIONS_PATH} className="inline-flex min-h-[44px] items-center text-sm font-medium text-fg underline">All commissions</Link>
        <PageHeader title={one ? "Who did this visit?" : "Visits that need an answer"} description={one ? undefined : "Their commission isn't counted until you answer. Statements that are already final don't change by themselves."} />
      </div>
      {one ? <PeopleReview key={one.id} rows={[row(one.id, null)]} single {...shared} /> : reviews.length === 0 ? (
        <EmptyState title="Nothing needs an answer" description="Hone asks here when it can't tell who did a visit, or when its payments don't add up." />
      ) : (
        <>
          {people.length > 0 && (
            <Section id="people" title="Who did the treatment?">
              <PeopleReview rows={people.slice(0, PAGE).map((r) => row(r.visit, REVIEW_COPY[r.reason].title))} {...shared} />
              {people.length > PAGE && <p className="text-sm text-fg-muted">Showing the first {PAGE} of {people.length}. The rest show as you answer these.</p>}
            </Section>
          )}
          {others.length > 0 && (
            <Section id="records" title="Something in the record to fix">
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface text-sm" data-testid="review-records">
                {others.slice(0, PAGE).map((r) => <OtherRow key={`${r.visit}${r.practitioner ?? ""}`} r={r} v={row(r.visit, null)} person={r.practitioner ? names.get(r.practitioner) ?? null : null} />)}
              </ul>
            </Section>
          )}
        </>
      )}
    </div>
  );
}

function OtherRow({ r, v, person }: { r: Review; v: ReviewVisit; person: string | null }) {
  const copy = REVIEW_COPY[r.reason];
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="break-words font-medium text-fg">{v.day}{v.client ? `, ${v.client}` : ""}{v.visit.service ? `, ${v.visit.service}` : ""}</p>
        <p className="text-fg-muted">{person ? `${person}: ` : ""}{copy.title}</p>
      </div>
      {copy.fix === "agreement" && r.practitioner
        ? <Link href={`${COMMISSION_SETTINGS_PATH}/${r.practitioner}`} className="inline-flex min-h-[44px] items-center font-medium underline">Set a rate</Link>
        : v.visit.client_id && <Link href={`/clients/${v.visit.client_id}`} className="inline-flex min-h-[44px] items-center font-medium underline">Open client</Link>}
    </li>
  );
}
