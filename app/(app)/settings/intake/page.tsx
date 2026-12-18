import { redirect } from "next/navigation";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";

export default async function LegacyIntakeSettings() {
  const { practitioner } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return (
      <OwnerOnlyNotice>
        Only studio owners can manage the studio&rsquo;s client forms. To review a
        client&rsquo;s intake or consent, open that client.
      </OwnerOnlyNotice>
    );
  }
  redirect("/settings/forms/postcare");
}
