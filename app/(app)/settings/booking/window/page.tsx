import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { BookingView } from "../BookingView";

export default async function Booking_windowPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePractitionerWithStudio();
  return <BookingView view="window" searchParams={searchParams} />;
}
