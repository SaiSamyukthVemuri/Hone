import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { BookingView } from "../BookingView";

export default async function Booking_linkPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePractitionerWithStudio();
  return <BookingView view="link" searchParams={searchParams} />;
}
