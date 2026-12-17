import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import SettingsRoute from "@/app/(app)/settings/waitlist/replies/page";

export const dynamic = "force-dynamic";

export default async function Route(props: Parameters<typeof SettingsRoute>[0]) {
  await requirePractitionerWithStudio();
  return <SettingsRoute {...props} />;
}
