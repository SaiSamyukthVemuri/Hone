import { redirect } from "next/navigation";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";

// Old route, kept as a doorway: Forms & policies became three focused views
// under /settings/forms. Hash links (#postcare, #policies, #intake-preview) are
// forwarded by the client redirect on the destination (lib/settings/redirects).
// Client forms & care is owner-managed (HON-44): a practitioner is refused in place.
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
