"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Presence } from "@/components/motion/presence";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { dismissAll, settleArrivals, toastText, visibleToastIds } from "@/lib/notifications/toast";
import { useNotificationsLive } from "./NotificationsProvider";

export function NotificationToastView({ count, onDismiss }: { count: number; onDismiss: () => void }) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="notification-toast-region"
      className="pointer-events-none fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-[max(1rem,env(safe-area-inset-left))] right-24 z-45 flex justify-start md:left-auto md:right-[max(1rem,env(safe-area-inset-right))] md:justify-end print:hidden"
    >
      <Presence returnFocus={false}>
        {count > 0 && (
          <div
            data-testid="notification-toast"
            data-motion="toast"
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
      </Presence>
    </div>
  );
}

const NO_ARRIVALS: readonly string[] = [];

export function NotificationToast() {
  const live = useNotificationsLive();
  const router = useRouter();
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const [refreshing, startRefresh] = useTransition();
  const refreshedFor = useRef<string[]>([]);
  const lastPath = useRef<string | null>(null);
  const pathname = usePathname();
  const onNotificationsPage = pathname === "/notifications";
  const arrivals = live?.arrivals ?? NO_ARRIVALS;
  const persistedUnread = live?.persistedUnread ?? 0;
  useEffect(() => {
    const enteredPage = onNotificationsPage && lastPath.current !== pathname;
    lastPath.current = pathname;
    let settled = dismissed;
    if (!refreshing && refreshedFor.current.length > 0) {
      settled = dismissAll(settled, refreshedFor.current);
      refreshedFor.current = [];
    }
    const plan = settleArrivals(arrivals, settled, { onNotificationsPage, enteredPage, persistedUnread, refreshing });
    if (plan.dismiss.length > 0) settled = dismissAll(settled, plan.dismiss);
    if (settled !== dismissed) setDismissed(settled);
    if (plan.refresh.length > 0) {
      refreshedFor.current = plan.refresh;
      startRefresh(() => router.refresh());
    }
  }, [arrivals, dismissed, onNotificationsPage, pathname, persistedUnread, refreshing, router]);
  const readElsewhere = live?.readElsewhere ?? 0;
  const shownElsewhere = useRef(readElsewhere);
  useEffect(() => {
    if (shownElsewhere.current === readElsewhere) return;
    shownElsewhere.current = readElsewhere;
    if (onNotificationsPage) router.refresh();
  }, [onNotificationsPage, readElsewhere, router]);
  const ids = visibleToastIds(arrivals, dismissed, { onNotificationsPage, persistedUnread });
  return <NotificationToastView count={ids.length} onDismiss={() => setDismissed((d) => dismissAll(d, ids))} />;
}
