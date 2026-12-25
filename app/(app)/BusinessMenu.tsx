"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Presence } from "@/components/motion/presence";
import { PendingLink } from "@/components/pending-link";
import { cx, NAV_ROW_FEEDBACK, NAV_ROW_FOCUS } from "@/components/ui/control-base";
import { businessMenuItems, BUSINESS_MENU_LABEL, isBusinessPath } from "@/lib/nav/business-menu";
import { isCurrentSection } from "./PrimaryNavLink";

export function BusinessMenu({ commissions = false, showOutstanding = false, insurance = false }: { commissions?: boolean; showOutstanding?: boolean; insurance?: boolean }) {
  const pathname = usePathname();
  const [openedOn, setOpenedOn] = useState<string | null | undefined>(undefined);
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    setOpenedOn(undefined);
  }
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const open = openedOn !== undefined && openedOn === pathname;
  const setOpen = (next: boolean) => setOpenedOn(next ? pathname : undefined);
  const current = isBusinessPath(pathname);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpenedOn(undefined);
        buttonRef.current?.focus();
      }
    }
    function onPointerDown(e: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpenedOn(undefined);
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  return (
    <div
      ref={rootRef}
      className="relative"
      onBlur={(e) => {
        if (open && e.relatedTarget && !rootRef.current?.contains(e.relatedTarget as Node)) setOpenedOn(undefined);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        data-testid="nav-business"
        aria-expanded={open}
        aria-controls="business-menu-panel"
        aria-current={current ? "page" : undefined}
        onClick={() => setOpen(!open)}
        className={cx(
          "flex min-h-11 items-center gap-1 rounded-md px-3 py-2 pointer-fine:min-h-0",
          current
            ? `bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100 ${NAV_ROW_FOCUS}`
            : NAV_ROW_FEEDBACK,
        )}
      >
        {BUSINESS_MENU_LABEL}
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="currentColor"
          className={`h-4 w-4 text-neutral-500 transition-transform ${open ? "rotate-180" : ""}`}
        >
          <path
            fillRule="evenodd"
            d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.06l3.71-3.83a.75.75 0 1 1 1.08 1.04l-4.25 4.39a.75.75 0 0 1-1.08 0L5.21 8.27a.75.75 0 0 1 .02-1.06Z"
            clipRule="evenodd"
          />
        </svg>
      </button>
      <Presence>
        {open && (
          <div
            id="business-menu-panel"
            role="group"
            aria-label="Business"
            data-motion="menu"
            data-motion-from="top-left"
            className="absolute left-0 z-40 mt-2 flex w-56 flex-col gap-0.5 rounded-lg border border-neutral-200 bg-white p-2 text-sm shadow-lg dark:border-neutral-800 dark:bg-neutral-950"
          >
            {businessMenuItems(commissions, showOutstanding, insurance).map((item) => {
              const here = isCurrentSection(pathname, item.href, item.match);
              return (
                <PendingLink
                  key={item.href}
                  href={item.href}
                  data-testid={item.testId}
                  pendingLabel={`Opening ${item.label}…`}
                  aria-current={here ? "page" : undefined}
                  onClick={here ? () => setOpen(false) : undefined}
                  className={cx(
                    "flex min-h-11 items-center rounded-md px-3 py-2 pointer-fine:min-h-10",
                    here ? `bg-neutral-100 dark:bg-neutral-800 ${NAV_ROW_FOCUS}` : NAV_ROW_FEEDBACK,
                  )}
                >
                  {item.label}
                </PendingLink>
              );
            })}
          </div>
        )}
      </Presence>
    </div>
  );
}
