"use client";

import { PORTAL_PAGE_CHANGED } from "@/lib/portal/page-changed";

export function PortalPageReload({ error }: { error: string | null }) {
  if (error !== PORTAL_PAGE_CHANGED) return null;
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className="inline-flex min-h-11 items-center self-start text-[14px] font-medium underline underline-offset-4"
    >
      Reload page
    </button>
  );
}
