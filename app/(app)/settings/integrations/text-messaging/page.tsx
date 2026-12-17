import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { PendingLink } from "@/components/pending-link";
import {
  OwnerOnlyNotice,
  SettingsViewHeading,
  STUDIO_WIDE_SCOPE,
} from "@/components/settings/view-heading";
import { SmsSenderStatusCard } from "../SmsSenderStatusCard";
import {
  presentSenderStatus,
  readOwnStudioSmsSender,
  sharedSenderTexting,
} from "@/lib/sms/sender-status";

export default async function TextMessagingSetupPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can view the text-message sending number.</OwnerOnlyNotice>;
  }

  const smsRead = await createClient().then((supabase) =>
    readOwnStudioSmsSender(supabase, studio.id),
  );

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Text-message setup" scope={STUDIO_WIDE_SCOPE}>
        The sending number for {studio.name}. Which messages are sent is chosen
        under{" "}
        <PendingLink
          href="/settings/studio/text-messages"
          pendingLabel="Loading settings…"
          className="underline"
        >
          Studio &gt; Text-message preferences
        </PendingLink>
        .
      </SettingsViewHeading>
      <SmsSenderStatusCard view={presentSenderStatus(smsRead, sharedSenderTexting())} />
    </section>
  );
}
