import { redirect } from "next/navigation";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";

// /settings/forms is only a doorway to Postcare. Client forms & care is
// studio-wide and owner-managed (HON-44): a practitioner is refused in place.
// A practitioner reviews a client's intake and consent from that client.
export default async function FormsIndex() {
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
