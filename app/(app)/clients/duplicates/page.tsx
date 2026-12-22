import { Suspense } from "react";

import { parseDuplicateParams, type DuplicateParams } from "@/lib/clients/duplicate-review";
import { loadDuplicates } from "@/lib/clients/duplicate-review-read";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

import { DuplicatesHeader, DuplicatesScreen, DuplicatesSkeleton } from "./duplicate-screen";

export const metadata = { title: "Possible duplicates" };

export default async function DuplicatesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePractitionerWithStudio();
  const params = parseDuplicateParams(await searchParams);
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <DuplicatesHeader />
      <Suspense fallback={<DuplicatesSkeleton />}>
        <Duplicates params={params} />
      </Suspense>
    </div>
  );
}

async function Duplicates({ params }: { params: DuplicateParams }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const read = await loadDuplicates(practitioner, studio.id, params, new Date());
  return <DuplicatesScreen read={read} params={params} timeZone={studio.timezone} />;
}
