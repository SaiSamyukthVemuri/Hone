import { redirect } from "next/navigation";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { personalCalendarSlot } from "./personal-slot";

export default async function CalendarSettingsIndex() {
  const { practitioner } = await requirePractitionerWithStudio();
  if (practitioner.role === "owner") redirect("/settings/calendar/display");
  const first = personalCalendarSlot?.views[0];
  redirect(first ? `/settings/calendar/${first.slug}` : "/settings/profile");
}
