import { createAdminClient } from "@/lib/supabase/admin-server";
import { dbErrorCode } from "@/lib/logging/error-class";

export const AWAITING_REVIEW_ROBOTS = { index: false, follow: false } as const;

// Security: a self-serve studio's booking page stays out of search until an operator reviews it (AUD1878-07).
export async function bookingPageAwaitingReview(slug: string): Promise<boolean> {
  const admin = createAdminClient();
  const { data, error } = await admin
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
  if (data !== null) return data.reviewed_at === null;
  // Security: a paid studio provisioned before 0437 has no review row; its paid welcome row keeps it noindex.
  const paid = await admin
    .from("studio_welcome_emails")
    .select("studio_id, studios!inner(slug)")
    .eq("studios.slug", slug)
    .eq("source", "paid")
    .limit(1);
  if (paid.error) {
    console.error(
      JSON.stringify({ event: "booking_page_review_read_failed", code: dbErrorCode(paid.error), timestamp: new Date().toISOString() }),
    );
    return true;
  }
  return (paid.data ?? []).length > 0;
}
