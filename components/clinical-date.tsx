"use client";

import { formatClinicalDate } from "@/lib/clinical-notes/clinical-date";

export function ClinicalDate({
  iso,
  className,
}: {
  iso: string | null | undefined;
  className?: string;
}) {
  return <span className={className}>{formatClinicalDate(iso)}</span>;
}
