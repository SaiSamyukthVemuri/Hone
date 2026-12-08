import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { markBookingPageReviewedAction } from "./actions";

export async function BookingPageReviewSection({ studioId }: { studioId: string }) {
  await requirePlatformAdmin();
  const { data, error } = await createAdminClient()
    .from("studio_booking_page_reviews")
    .select("reviewed_at, reviewed_by")
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
  if (!data) return null;
  return (
    <section>
      <h2 className="mb-3 text-xl font-medium">Booking page in search</h2>
      {data.reviewed_at ? (
        <p className="text-sm">
          Reviewed {new Date(data.reviewed_at).toLocaleString("en-CA")} by {data.reviewed_by}. Search engines may list it.
        </p>
      ) : (
        <form action={markBookingPageReviewedAction} className="flex flex-wrap items-center gap-3 text-sm">
          <input type="hidden" name="studio_id" value={studioId} />
          <span>Hidden from search until reviewed.</span>
          <button
            type="submit"
            className="inline-flex min-h-[40px] items-center justify-center rounded-md border border-neutral-300 px-4 py-2 font-medium"
          >
            Mark booking page reviewed
          </button>
        </form>
      )}
    </section>
  );
}
