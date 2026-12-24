"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Presence } from "@/components/motion/presence";
import { NAV_ROW_FEEDBACK, cx } from "@/components/ui/control-base";
import { NotificationsPanel } from "./NotificationsPanel";
import { useNotificationsLive } from "./NotificationsProvider";

export function NotificationsBell({ unread: serverUnread }: { unread: number }) {
  const live = useNotificationsLive();
  const unread = live ? live.unread : serverUnread;
  const pathname = usePathname();
  const [openedOn, setOpenedOn] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const open = openedOn !== null && openedOn === pathname;

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      setOpenedOn(null);
      button.current?.focus();
    }
    function onPointerDown(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpenedOn(null);
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  useEffect(() => setOpenedOn(null), [pathname]);

  return (
    <div
      ref={root}
      className="shrink-0 sm:relative"
      onBlur={(e) => {
        if (open && e.relatedTarget && !root.current?.contains(e.relatedTarget as Node)) setOpenedOn(null);
      }}
      onClick={(e) => {
        const link = (e.target as Element).closest("a");
        if (link && link.pathname === pathname) setOpenedOn(null);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? "notifications-panel" : undefined}
        data-testid="nav-notifications"
        onClick={() => setOpenedOn(open ? null : pathname)}
        className={cx("relative flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md", NAV_ROW_FEEDBACK)}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-5 w-5"
        >
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unread > 0 && (
          <span
            aria-hidden="true"
            className="absolute -right-0.5 -top-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-rose-600 px-1 text-[11px] font-semibold leading-[18px] text-white"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      <Presence>{open && <NotificationsPanel live={live} onOpenHere={() => setOpenedOn(null)} />}</Presence>
    </div>
  );
}
