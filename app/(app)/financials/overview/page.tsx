import { Suspense } from "react";

import { SnapshotFigures } from "@/components/practice-snapshot/snapshot-figures";
import { readAheadWeek } from "@/lib/booking/reporting-period";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { BookedAhead, BookedAheadPending } from "./booked-ahead";

export const dynamic = "force-dynamic";

export const metadata = { title: "Business overview" };

export default async function BusinessOverviewPage({ searchParams }: { searchParams: Promise<{ ahead?: string | string[] }> }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <section className="rounded-xl border border-line bg-surface-sunken p-6 text-sm text-fg">Only the studio owner can see studio financials.</section>;
  }
  const week = readAheadWeek((await searchParams).ahead);
  return (
    <div className="flex w-full max-w-[920px] flex-col gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>
      <div className="rounded-xl border border-line bg-surface px-4 pb-1 pt-2">
        <SnapshotFigures studioId={studio.id} />
      </div>
      <Suspense key={week} fallback={<BookedAheadPending week={week} />}>
        <BookedAhead studio={studio} viewer={practitioner} week={week} />
      </Suspense>
    </div>
  );
}
