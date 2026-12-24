"use client";

import { useEffect } from "react";
import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { usePathname } from "next/navigation";
import { APP_MAIN_FULL, APP_MAIN_NORMAL, calendarUsesFullWidth } from "@/lib/calendar/page-width";
import { useAppHeaderHeight } from "@/components/use-app-header-height";

export function AppMain({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const path = pathname?.replace(/\/$/, "");
  const wide = calendarUsesFullWidth(pathname);
  const contained = path === "/clients"
    ? CLIENT_DIRECTORY_MAIN
    : path === "/dashboard" || path === "/records" || path === WAITLIST_PATH || path === EMAIL_TEMPLATES_PATH
    ? "mx-auto max-w-[86rem] px-4 py-6 md:px-8 md:py-8"
    : isClientProfilePath(path)
      ? CLIENT_PROFILE_MAIN
      : APP_MAIN_NORMAL;

  return (
    <>
      <ScrollPaddingBelowHeader />
      <main id="main-content" data-testid="app-main" data-width={wide ? "full" : "contained"} className={wide ? APP_MAIN_FULL : contained}>
        {children}
      </main>
    </>
  );
}

// Constraint: the email editor needs room for controls beside a full-width email preview.
const EMAIL_TEMPLATES_PATH = "/settings/messages/email-templates";

export const CLIENT_DIRECTORY_MAIN = "mx-auto max-w-[1290px] px-4 py-6 md:px-8 md:py-[34px]";

export const CLIENT_PROFILE_MAIN = "mx-auto max-w-[1200px] px-4 py-6 md:px-8 md:py-8";

const CLIENT_PROFILE_RE = /^\/clients\/(?!(?:new|groups)$)[^/]+$/;

function isClientProfilePath(path: string | undefined): boolean {
  return path !== undefined && CLIENT_PROFILE_RE.test(path);
}

function ScrollPaddingBelowHeader() {
  const headerHeight = useAppHeaderHeight();
  useEffect(() => {
    if (headerHeight <= 0) return;
    const root = document.documentElement;
    const previous = root.style.scrollPaddingTop;
    root.style.scrollPaddingTop = `${headerHeight + 8}px`;
    return () => {
      root.style.scrollPaddingTop = previous;
    };
  }, [headerHeight]);
  return null;
}
