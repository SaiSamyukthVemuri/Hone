import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";
import type { SetupCardState } from "@/lib/dashboard/setup-card-model";

const CARD =
  "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 px-4 py-3 dark:border-neutral-800";
const LINK = buttonClasses({ variant: "secondary", size: "sm", className: "shrink-0" });

export function SetupStateNotice({ state }: { state: SetupCardState }) {
  if (state.kind === "paused_by_owner") {
    const first = state.choices[0];
    return (
      <section
        aria-label="New-client booking"
        data-testid="setup-paused-by-owner"
        className={CARD}
      >
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="text-sm font-medium">New-client booking is off</h2>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {first?.label ?? "This studio is not taking new clients directly."}{" "}
            That is your setting, not unfinished setup.
          </p>
        </div>
        <Link href={first?.href ?? "/settings/booking"} className={LINK}>
          Change setting
        </Link>
      </section>
    );
  }
  if (state.kind === "finish_launch") {
    return (
      <section aria-label="Finish setup" data-testid="setup-finish-launch" className={CARD}>
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="text-sm font-medium">Booking is ready</h2>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            A few launch items are still open: confirmation emails, aftercare
            text or your policies.
          </p>
        </div>
        <Link href="/settings/launch" className={LINK}>
          Finish setup
        </Link>
      </section>
    );
  }
  return null;
}
