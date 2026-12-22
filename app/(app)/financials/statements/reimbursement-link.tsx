"use client";

import { useSelectedLayoutSegment } from "next/navigation";

import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";

export function ReimbursementLink({ href }: { href: string }) {
  if (useSelectedLayoutSegment() !== null) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-4 text-sm text-fg">
      <p>Does this client claim treatment from their insurer?</p>
      <PendingLink href={href} pendingLabel="Opening the receipt…" className={buttonClasses({ variant: "secondary" })}>
        Receipt for an insurer
      </PendingLink>
    </div>
  );
}
