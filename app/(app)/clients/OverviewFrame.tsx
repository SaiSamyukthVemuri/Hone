"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { overviewRowLinkId } from "@/lib/clients/directory-query";

export function OverviewFrame({
  clientId,
  title,
  meta,
  closeHref,
  children,
}: {
  clientId: string;
  title: string;
  meta?: ReactNode;
  closeHref: string;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const closeLink = useRef<HTMLAnchorElement>(null);
  const closing = useRef(false);

  useEffect(() => {
    const el = heading.current;
    if (el) {
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "nearest" });
    }
    return () => {
      if (closing.current) {
        document.getElementById(overviewRowLinkId(clientId))?.focus({ preventScroll: true });
      }
    };
  }, [clientId]);

  return (
    <aside
      aria-labelledby={`client-overview-title-${clientId}`}
      className="mt-3 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          closing.current = true;
          closeLink.current?.click();
        }
      }}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2
            ref={heading}
            id={`client-overview-title-${clientId}`}
            tabIndex={-1}
            className="text-lg font-semibold outline-none"
          >
            {title}
          </h2>
          {meta}
        </div>
        <Link
          ref={closeLink}
          href={closeHref}
          scroll={false}
          onClick={() => {
            closing.current = true;
          }}
          aria-label={`Close overview for ${title}`}
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-neutral-300 px-3 text-xs font-medium dark:border-neutral-700"
        >
          Close
        </Link>
      </div>
      {children}
    </aside>
  );
}
