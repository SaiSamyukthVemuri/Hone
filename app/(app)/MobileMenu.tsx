"use client";

import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { signOut } from "./dashboard/actions";
import { endIdentity } from "@/lib/note-drafts/draft-registry";
import { endBlockDrafts } from "@/lib/sessions/block-draft-scope";
import { SignOutMenuItem } from "./SignOutMenuItem";
import { useSetSignOutInFlight, useSignOutInFlight } from "./signout-flight";
import { SignOutFlightReporter } from "./SignOutFlightReporter";
import { useGettingStartedCompleteOnOpen } from "./use-getting-started-complete";
import { Presence } from "@/components/motion/presence";
import { cx, NAV_ROW_FEEDBACK, PRESS_TRANSITION } from "@/components/ui/control-base";
import { businessMenuItems, BUSINESS_MENU_LABEL, MY_EARNINGS_ITEM, type CommissionLink } from "@/lib/nav/business-menu";
import { spinnerClasses } from "@/components/ui/spinner";
import { isCurrentSection, NAV_LINK_CURRENT, type NavMatch } from "./PrimaryNavLink";

export function MobileMenu({
  admin,
  displayName,
  studioName,
  role,
  canSwitchStudio,
  showWaitlist = false,
  showOutstanding = false,
  commissions = null,
  insurance = false,
}: {
  admin: boolean;
  displayName: string;
  studioName: string;
  role: string;
  canSwitchStudio: boolean;
  showWaitlist?: boolean;
  showOutstanding?: boolean;
  commissions?: CommissionLink;
  insurance?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const setupComplete = useGettingStartedCompleteOnOpen(open, role === "owner");
  const signingOut = useSignOutInFlight();
  const setSignOutInFlight = useSetSignOutInFlight();
  const rootRef = useRef<HTMLDivElement>(null);

  const submitted = useRef(false);
  useEffect(() => {
    if (!signingOut) submitted.current = false;
  }, [signingOut]);

  const deferredClose = useRef(false);
  const close = useCallback(() => {
    if (signingOut) {
      deferredClose.current = true;
      return;
    }
    setOpen(false);
  }, [signingOut]);
  useEffect(() => {
    if (signingOut || !deferredClose.current) return;
    deferredClose.current = false;
    setOpen(false);
  }, [signingOut]);

  const isHeld = () => signingOut;

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && rootRef.current?.contains(document.activeElement)) {
        triggerRef.current?.focus();
      }
      if (e.key === "Escape") close();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, close]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        close();
      }
    }
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open, close]);

  const router = useRouter();
  const [navPending, startNav] = useTransition();
  const [navLabel, setNavLabel] = useState<string | null>(null);
  const navLockRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!navPending) navLockRef.current = false;
  }, [navPending]);

  function navigate(
    e: React.MouseEvent<HTMLAnchorElement>,
    href: string,
    label: string,
  ) {
    if (
      e.defaultPrevented ||
      e.button !== 0 ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey
    ) {
      return;
    }
    if (navLockRef.current) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    setNavLabel(label);
    close();
    triggerRef.current?.focus();
    const target = new URL(href, window.location.href);
    const samePage =
      target.pathname === window.location.pathname &&
      target.search === window.location.search;
    if (samePage && target.hash !== window.location.hash) {
      router.push(href);
      return;
    }
    if (samePage) {
      return;
    }
    navLockRef.current = true;
    startNav(() => {
      router.push(href);
    });
  }

  const pathname = usePathname();
  const currentFor = (href: string, match: NavMatch = "section") =>
    isCurrentSection(pathname, href, match);
  const workItem = (item: { href: string; label: string; match?: NavMatch }, nested: boolean) =>
    isHeld() ? (
      <span
        key={item.href}
        aria-disabled="true"
        className={cx(
          "flex min-h-[44px] cursor-not-allowed items-center rounded-md px-3 py-2 opacity-50",
          nested && "pl-6",
        )}
      >
        {item.label}
      </span>
    ) : (
      <Link
        key={item.href}
        href={item.href}
        onClick={(e) => navigate(e, item.href, item.label)}
        aria-current={currentFor(item.href, item.match) ? "page" : undefined}
        className={cx(
          "flex min-h-[44px] items-center rounded-md px-3 py-2",
          currentFor(item.href, item.match) ? NAV_LINK_CURRENT : NAV_ROW_FEEDBACK,
          nested && "pl-6",
        )}
      >
        {item.label}
      </Link>
    );

  return (
    <div ref={rootRef} className="relative lg:hidden">

      <form
        action={signOut}
        id="signout-mobile"
        className="hidden"
        onSubmit={(event) => {
          if (submitted.current) {
            event.preventDefault();
            return;
          }
          submitted.current = true;
          setSignOutInFlight(true);
          endIdentity();
          endBlockDrafts();
        }}
      >
        <SignOutFlightReporter />
      </form>
      <button
        ref={triggerRef}
        type="button"
        aria-label="Open navigation menu"
        aria-expanded={open}
        aria-controls="mobile-navigation-panel"
        onClick={() => (open ? close() : setOpen(true))}
        className="relative flex min-h-[44px] cursor-pointer select-none items-center gap-2 rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium dark:border-neutral-700"
      >
        <span className={cx(PRESS_TRANSITION, navPending && "opacity-0")}>
          Menu
        </span>
        {navPending && (
          <span
            data-nav-pending="true"
            aria-hidden="true"
            className={cx(
              "pointer-events-none absolute inset-0 m-auto",
              spinnerClasses("sm"),
            )}
          />
        )}
      </button>
      <span role="status" className="sr-only">
        {navPending && navLabel ? `Opening ${navLabel}…` : ""}
      </span>
      <Presence>
        {open && (
          <nav
            id="mobile-navigation-panel"
            aria-label="Mobile navigation"
            data-motion="menu"
            data-motion-from="top-right"
            className="fixed inset-x-3 top-16 z-40 flex max-h-[75vh] flex-col gap-0.5 overflow-y-auto rounded-lg border border-neutral-200 bg-white p-2 text-sm shadow-lg dark:border-neutral-800 dark:bg-neutral-950"
          >
            <div className="border-b border-neutral-200 px-3 pb-2 pt-1 dark:border-neutral-800">
              <p className="truncate text-sm font-medium">
                {displayName.includes("@") ? "My account" : displayName}
              </p>
              <p className="truncate text-xs text-neutral-500">
                {studioName} · {role === "owner" ? "Owner" : "Practitioner"}
              </p>
              {displayName.includes("@") && (
                <p className="truncate text-[11px] text-neutral-400">
                  {displayName}
                </p>
              )}
            </div>
            {[
              { href: "/dashboard", label: "Dashboard", match: "exact" as const },
              { href: "/clients", label: "Clients" },
              { href: "/calendar", label: "Calendar" },
              ...(showWaitlist ? [{ href: WAITLIST_PATH, label: "Waitlist" }] : []),
              { href: "/records", label: "Records" },
              ...(commissions === "own" ? [MY_EARNINGS_ITEM] : []),
            ].map((item) => workItem(item, false))}

            {role === "owner" && (
              <div role="group" aria-labelledby="mobile-nav-business-heading" className="contents">
                <span
                  id="mobile-nav-business-heading"
                  data-testid="mobile-nav-business-heading"
                  className="px-3 pb-0.5 pt-2 text-xs font-medium uppercase tracking-wide text-neutral-500"
                >
                  {BUSINESS_MENU_LABEL}
                </span>
                {businessMenuItems(commissions === "studio", showOutstanding, insurance).map((item) => workItem(item, true))}
              </div>
            )}
            <div className="mt-0.5 flex flex-col gap-0.5 border-t border-neutral-200 pt-1 dark:border-neutral-800">
              {[
                { href: "/settings", label: "Settings" },
                ...(role === "owner" && !setupComplete
                    ? [{ href: "/getting-started", label: "Getting Started" }]
                    : []),
                ...(canSwitchStudio
                  ? [
                      {
                        href: "/no-access?reason=multiple-studios",
                        label: "Switch studio",
                      },
                    ]
                  : []),
                ...(admin ? [{ href: "/admin", label: "Admin Console" }] : []),
              ].map((item) => (
                isHeld() ? (
                  <span
                    key={item.href}
                    aria-disabled="true"
                    className="flex min-h-[44px] cursor-not-allowed items-center rounded-md px-3 py-2 opacity-50"
                  >
                    {item.label}
                  </span>
                ) : (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={(e) => navigate(e, item.href, item.label)}
                    aria-current={currentFor(item.href) ? "page" : undefined}
                    className={cx(
                      "flex min-h-[44px] items-center rounded-md px-3 py-2",
                      currentFor(item.href) ? NAV_LINK_CURRENT : NAV_ROW_FEEDBACK,
                    )}
                  >
                    {item.label}
                  </Link>
                )
              ))}

                <SignOutMenuItem
                  formId="signout-mobile"
                  minHeight="min-h-[44px]"
                  busy={signingOut}
                />
            </div>
          </nav>
        )}
      </Presence>
    </div>
  );
}
