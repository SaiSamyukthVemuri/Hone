import { Skeleton } from "@/components/ui/skeleton";

export function JourneySkeleton() {
  return (
    <div role="status" aria-label="Loading the messages" className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
      <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-4">
        <Skeleton className="h-5 w-24" />
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[66px] w-full" />)}
      </div>
      <div className="flex flex-col gap-5 rounded-xl border border-line bg-surface p-4">
        <Skeleton className="h-5 w-44" />
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 w-full" />)}
      </div>
    </div>
  );
}
