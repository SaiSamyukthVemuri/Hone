"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Presence } from "@/components/motion/presence";
import { signOut } from "./dashboard/actions";
import { endIdentity } from "@/lib/note-drafts/draft-registry";
import { endBlockDrafts } from "@/lib/sessions/block-draft-scope";
import { SignOutMenuItem } from "./SignOutMenuItem";
import { useSetSignOutInFlight, useSignOutInFlight } from "./signout-flight";
import { SignOutFlightReporter } from "./SignOutFlightReporter";
import { useGettingStartedCompleteOnOpen } from "./use-getting-started-complete";

export function AccountMenu({
  displayName,
  studioName,
  role,
  admin,
  canSwitchStudio,
}: {
  displayName: string;
  studioName: string;
  role: string;
  admin: boolean;
  canSwitchStudio: boolean;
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
  const firstName = displayName.trim().split(/\s+/)[0] || "Account";
  const roleLabel = role === "owner" ? "Owner" : "Practitioner";

  return (
    <div ref={rootRef} className="relative shrink-0">

      <form
        action={signOut}
        id="signout-account"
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
        type="button"
        aria-label="Open account menu"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        className="flex min-h-[40px] items-center gap-1.5 rounded-md border border-neutral-300 px-3 py-1.5 text-sm hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
      >
        <span className="max-w-[12ch] truncate font-medium">{firstName}</span>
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
          <nav
            aria-label="Account menu"
            data-motion="menu"
            data-motion-from="top-right"
            className="absolute right-0 z-40 mt-2 flex w-64 flex-col gap-0.5 rounded-lg border border-neutral-200 bg-white p-2 text-sm shadow-lg dark:border-neutral-800 dark:bg-neutral-950"
          >
            <div className="border-b border-neutral-200 px-3 pb-2 pt-1 dark:border-neutral-800">
              <p className="font-medium">{displayName}</p>
              <p className="text-xs text-neutral-500">
                {studioName} · {roleLabel}
              </p>
            </div>
            {[
              { href: "/settings", label: "Settings" },
              ...(role === "owner" && setupComplete === false
                ? [{ href: "/getting-started", label: "Getting Started" }]
                : []),
              ...(canSwitchStudio
                ? [{ href: "/no-access?reason=multiple-studios", label: "Switch studio" }]
                : []),
              ...(admin ? [{ href: "/admin", label: "Admin" }] : []),
            ].map((item) => (
              isHeld() ? (
                <span
                  key={item.href}
                  aria-disabled="true"
                  className="flex min-h-[40px] cursor-not-allowed items-center rounded-md px-3 py-2 opacity-50"
                >
                  {item.label}
                </span>
              ) : (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={close}
                  className="flex min-h-[40px] items-center rounded-md px-3 py-2 hover:bg-neutral-100 dark:hover:bg-neutral-900"
                >
                  {item.label}
                </Link>
              )
            ))}
            <div className="mt-0.5 border-t border-neutral-200 pt-1 dark:border-neutral-800">

                <SignOutMenuItem
                  formId="signout-account"
                  minHeight="min-h-[40px]"
                  busy={signingOut}
                />
            </div>
          </nav>
        )}
      </Presence>
    </div>
  );
}
