import { redirect } from "next/navigation";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { TEXTING_HREF } from "@/lib/sms/texting-overview";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";

export default async function StudioTextMessagesPage() {
  const { practitioner } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return <OwnerOnlyNotice>Only studio owners can change text messages.</OwnerOnlyNotice>;
  redirect(TEXTING_HREF);
}
