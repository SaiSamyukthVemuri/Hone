import { createAdminClient } from "@/lib/supabase/admin-server";
import { requirePractitionerWithStudio, type PractitionerWithStudio } from "@/lib/supabase/queries";
import { readCanadianEnrollment } from "@/lib/sms/canadian-enrollment";
import { ownerCanTurnOnTexts } from "@/lib/sms/texting-overview-read";
import { canadianOffer } from "./canadian-offer";
import { TurnOnTexts } from "./TurnOnTexts";

// Constraint: the getting started page supplies only a studio. Resolve its owner before any admin read.
export async function TextsToTurnOn({ studioId, session }: { studioId: string; session?: PractitionerWithStudio }) {
  try {
    const { practitioner, studio } = session ?? await requirePractitionerWithStudio();
    if (studio.id !== studioId || practitioner.studio_id !== studioId || !practitioner.active ||
        practitioner.role !== "owner" || !practitioner.user_id) return null;
    const admin = createAdminClient();
    if (!await ownerCanTurnOnTexts(admin, studioId)) return null;
    const policy = await readCanadianEnrollment(admin, studioId);
    if (policy?.state !== "off") return null;
    const offer = canadianOffer(studio, practitioner.user_id, policy);
    return <TurnOnTexts key={offer.proof} offer={offer} />;
  } catch {
    return null;
  }
}
