import Link from "next/link";
import type { StartSessionRefusal } from "./actions";

export function StartSessionRefusalNotice({ refusal }: { refusal: StartSessionRefusal }) {
  return (
    <section
      role="alert"
      data-testid="session-start-billing-paused"
      className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <p>{refusal.message}</p>
      {refusal.billingHref && (
        <Link href={refusal.billingHref} className="inline-flex min-h-[44px] items-center font-medium hover:underline">
          Open Settings, Subscription
        </Link>
      )}
    </section>
  );
}
