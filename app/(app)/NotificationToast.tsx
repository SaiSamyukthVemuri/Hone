"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { dismissAll, toastText, visibleToastIds } from "@/lib/notifications/toast";
import { useNotificationsLive } from "./NotificationsProvider";

export function NotificationToastView({ count, onDismiss }: { count: number; onDismiss: () => void }) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="notification-toast-region"
      className="pointer-events-none fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-[max(1rem,env(safe-area-inset-left))] right-24 z-45 flex justify-start md:left-auto md:right-[max(1rem,env(safe-area-inset-right))] md:justify-end print:hidden"
    >
      {count > 0 && (
        <div
          data-testid="notification-toast"
          className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-lg border border-line-strong bg-surface py-2 pl-4 pr-2 text-sm text-fg shadow-lg"
        >
          <p className="font-medium">{toastText(count)}</p>
          <PendingLink
            href="/notifications"
            pendingLabel="Opening Notifications…"
            className={buttonClasses({ variant: "secondary", size: "sm" })}
          >
            View
          </PendingLink>
          <button
            type="button"
            aria-label="Dismiss new notifications"
            onClick={onDismiss}
            className={buttonClasses({ variant: "quiet", size: "sm", className: "min-w-[44px]" })}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      )}
    </div>
  );
}

const NO_ARRIVALS: readonly string[] = [];

export function NotificationToast() {
  const live = useNotificationsLive();
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const pathname = usePathname();
  const arrivals = live?.arrivals ?? NO_ARRIVALS;
  const persistedUnread = live?.persistedUnread ?? 0;
  const settled = pathname === "/notifications" || persistedUnread === 0;
  useEffect(() => {
    if (settled && arrivals.length > 0) setDismissed((d) => dismissAll(d, arrivals));
  }, [settled, arrivals]);
  const ids = visibleToastIds(arrivals, dismissed, { onNotificationsPage: pathname === "/notifications", persistedUnread });
  return <NotificationToastView count={ids.length} onDismiss={() => setDismissed((d) => dismissAll(d, ids))} />;
}
