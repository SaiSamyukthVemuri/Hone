import { notFound } from "next/navigation";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { readBenchmarks } from "@/lib/business-analytics/benchmarks/read";
import { Tabs } from "../analytics-tabs";
import { Participation } from "./participation";
import { BenchmarkPanel } from "./panel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Analytics · Benchmarks" };

export default async function BenchmarksPage() {
  if (process.env.HONE_BENCHMARKS_ENABLED !== "true") notFound();
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") notFound();

  const report = await readBenchmarks(
    await createClient(), studio, new Date(),
  );
  return (
    <section className="space-y-6">
      <Tabs current="Benchmarks" />
      <BenchmarkPanel report={report} />
      {report.participation ? (
        <Participation key={studio.id + "-" + report.participation.revision}
          studioId={studio.id} studioName={studio.name} {...report.participation} />
      ) : (
        <p role="alert">We couldn’t verify network participation. Refresh to check your current choice.</p>
      )}
    </section>
  );
}
