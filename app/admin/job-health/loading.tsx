import { AdminHeader, SectionHead } from "@/components/admin/kit";
import { Skeleton } from "@/components/ui/skeleton";

export default function JobHealthLoading() {
  return (
    <div aria-busy="true">
      <AdminHeader title="Job health" facts={["The work Hone does on a schedule", "Whether it is keeping up"]} />
      <p role="status" className="sr-only">Loading the jobs</p>
      <section className="mt-8">
        <SectionHead title="Jobs" />
        <ul className="flex flex-col divide-y divide-line border-b border-line">
          {Array.from({ length: 9 }, (_, i) => (
            <li key={i} className="grid gap-x-6 gap-y-2 py-4 sm:grid-cols-[minmax(0,1fr)_15rem]">
              <span className="flex flex-col gap-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-4 w-64 max-w-full" /></span>
              <span className="flex flex-col gap-2 sm:items-end"><Skeleton className="h-4 w-32" /><Skeleton className="h-3 w-36" /></span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
