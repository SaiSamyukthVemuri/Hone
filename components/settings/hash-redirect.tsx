"use client";

import { useLayoutEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SETTINGS_HASH_REDIRECTS } from "@/lib/settings/redirects";

export type MovedSections = Readonly<Record<string, string>>;

export function movedSectionTarget(hash: string, moved: MovedSections): string | null {
  const id = hash.replace(/^#/, "");
  return id && Object.prototype.hasOwnProperty.call(moved, id) ? moved[id] : null;
}

export function HashRedirect({ moved = SETTINGS_HASH_REDIRECTS }: { moved?: MovedSections }) {
  const router = useRouter();
  const pathname = usePathname();
  useLayoutEffect(() => {
    const apply = () => {
      const target = movedSectionTarget(window.location.hash, moved);
      if (!target) return;
      if (target === window.location.pathname) {
        window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
      } else {
        router.replace(target);
      }
    };
    apply();
    window.addEventListener("hashchange", apply);
    return () => window.removeEventListener("hashchange", apply);
  }, [moved, router, pathname]);
  return null;
}
