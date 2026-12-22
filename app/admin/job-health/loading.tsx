import { PageHeader } from "@/components/ui/page-header";
import { Panel } from "@/components/ui/panel";
import { Skeleton } from "@/components/ui/skeleton";

export default function JobHealthLoading() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <PageHeader title="Job health" description="The work Hone does on a schedule, and whether it is keeping up." />
      <p role="status" className="sr-only">Loading the jobs</p>
      <Panel title="Jobs">
        <ul className="flex flex-col divide-y divide-line">
          {Array.from({ length: 9 }, (_, i) => (
            <li key={i} className="grid gap-x-6 gap-y-2 py-4 first:pt-1 last:pb-1 sm:grid-cols-[minmax(0,1fr)_15rem]">
              <span className="flex flex-col gap-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-4 w-64 max-w-full" /></span>
              <span className="flex flex-col gap-2 sm:items-end"><Skeleton className="h-4 w-32" /><Skeleton className="h-3 w-36" /></span>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
