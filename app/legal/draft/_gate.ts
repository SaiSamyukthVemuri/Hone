import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const DRAFT_METADATA: Metadata = { robots: { index: false, follow: false } };

export function requireKappaStaging(): void {
  if (process.env.KAPPA_OWNER_ACCEPTANCE !== "true") notFound();
}
