import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import SettingsRoute from "@/app/(app)/settings/waitlist/archived/page";

export const dynamic = "force-dynamic";

export default async function Route() {
  await requirePractitionerWithStudio();
  return <SettingsRoute />;
}
