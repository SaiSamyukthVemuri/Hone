import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  OwnerOnlyNotice,
  SettingsViewHeading,
  STUDIO_WIDE_SCOPE,
} from "@/components/settings/view-heading";
import { TextMessagesParts } from "@/components/sms/TextMessagesParts";
import { TextingSendNotice } from "@/components/sms/TextingOverviewCard";
import { textingOverview } from "@/lib/sms/texting-overview";
import { readTextingFacts } from "@/lib/sms/texting-overview-read";
import { SmsSettingsForm } from "../SmsSettingsForm";

export default async function StudioTextMessagesPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return (
      <OwnerOnlyNotice>
        Only studio owners can change studio settings.
      </OwnerOnlyNotice>
    );
  }
  const overview = textingOverview(
    await readTextingFacts({ session: await createClient(), admin: createAdminClient(), studio }),
  );
  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Text messages" scope={STUDIO_WIDE_SCOPE}>
        Choose which texts your studio sends to clients.
      </SettingsViewHeading>
      <TextMessagesParts current="messages" />
      <TextingSendNotice overview={overview} />
      <SmsSettingsForm
        initial={{
          send_confirmation_sms: studio.send_confirmation_sms,
          send_24h_sms_reminders: studio.send_24h_sms_reminders,
          send_2h_sms_reminders: studio.send_2h_sms_reminders,
        }}
        messages={overview.messages}
      />
    </section>
  );
}
