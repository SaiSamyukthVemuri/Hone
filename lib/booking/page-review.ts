import { createAdminClient } from "@/lib/supabase/admin-server";
import { dbErrorCode } from "@/lib/logging/error-class";

export const AWAITING_REVIEW_ROBOTS = { index: false, follow: false } as const;

// Security: a self-serve studio's booking page stays out of search until an operator reviews it (AUD1878-07).
export async function bookingPageAwaitingReview(slug: string): Promise<boolean> {
  const { data, error } = await createAdminClient()
    .from("studio_booking_page_reviews")
    .select("reviewed_at, studios!inner(slug)")
    .eq("studios.slug", slug)
    .maybeSingle();
  if (error) {
    console.error(
      JSON.stringify({ event: "booking_page_review_read_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }),
    );
    return true;
  }
  return data !== null && data.reviewed_at === null;
}
