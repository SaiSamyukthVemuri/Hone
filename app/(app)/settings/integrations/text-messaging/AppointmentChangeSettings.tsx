import "server-only";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { readAppointmentChangeSettings } from "@/lib/sms/appointment-change";
import { AppointmentChangeSwitches } from "./AppointmentChangeSwitches";
import { canEnableTextSetting } from "./text-setting-permission";

export async function AppointmentChangeSettings({ studioId }: { studioId: string }) {
  // Constraint: outside the try, so its redirect is not swallowed.
  const { practitioner, studio } = await requirePractitionerWithStudio();
  try {
    if (studio.id !== studioId || practitioner.studio_id !== studioId || !practitioner.active ||
        !practitioner.user_id || practitioner.role !== "owner") return null;
    const settings = await readAppointmentChangeSettings(await createClient(), studioId);
    if (!settings) return null;
    const available = await canEnableTextSetting(practitioner, studioId).catch(() => false);
    return <AppointmentChangeSwitches key={studioId + JSON.stringify(settings)}
      studioId={studioId} settings={settings} available={available} />;
  } catch {
    return null;
  }
}
