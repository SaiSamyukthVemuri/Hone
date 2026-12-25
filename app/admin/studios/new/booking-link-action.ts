"use server";

import { suggestSlug } from "@/lib/commercial/offer";
import { commercialOperator } from "@/lib/commercial/server";
import { STUDIO_SLUG_RE, isReservedStudioSlug } from "@/lib/studios/reserved-identity";

export type BookingLinkCheck = { status: "free" | "unusable" | "failed" } | { status: "taken"; instead: string | null };

const usable = (value: string) => STUDIO_SLUG_RE.test(value) && !isReservedStudioSlug(value);

export async function checkBookingLinkAction(slug: string): Promise<BookingLinkCheck> {
  const { admin } = await commercialOperator("booking_link_checked", null);
  if (typeof slug !== "string" || !usable(slug)) return { status: "unusable" };
  const others = [2, 3, 4, 5].map((n) => `${suggestSlug(slug).slice(0, 58).replace(/-+$/, "")}-${n}`).filter(usable);
  const { data, error } = await admin.from("studios").select("slug").in("slug", [slug, ...others]);
  if (error) return { status: "failed" };
  const used = new Set((data as { slug: string }[]).map((row) => row.slug));
  return used.has(slug) ? { status: "taken", instead: others.find((other) => !used.has(other)) ?? null } : { status: "free" };
}
