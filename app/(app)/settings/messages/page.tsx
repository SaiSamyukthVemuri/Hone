import { getRequiredAppOrigin } from "@/lib/app-origin";
import { emailTestMode } from "@/lib/email/render/test-send";
import { buildMessagesOverview } from "@/lib/messages/overview";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { OwnerOnlyNotice, SettingsViewHeading, STUDIO_WIDE_SCOPE } from "@/components/settings/view-heading";
import { MessagesOverview, type TestSendState } from "./MessagesOverview";

export const metadata = { title: "Client messages" };

export default async function ClientMessagesPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can see and change client messages.</OwnerOnlyNotice>;
  }
  const mode = emailTestMode(getRequiredAppOrigin(), process.env);
  const test: TestSendState = mode.kind === "off" ? { available: false, reason: "Test emails are not set up on this site." } : { available: true };

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Client messages" scope={STUDIO_WIDE_SCOPE}>
        Every email and text your studio sends to clients, and when. Texts are set up under{" "}
        <PendingLink href="/settings/integrations/text-messaging" pendingLabel="Opening text-message setup…" className="underline">
          Text-message setup
        </PendingLink>
        .
      </SettingsViewHeading>
      <div>
        <PendingLink href="/settings/messages/email-templates" pendingLabel="Opening email templates…" className={buttonClasses({ variant: "secondary", size: "sm" })}>
          Email templates
        </PendingLink>
      </div>
      <MessagesOverview overview={buildMessagesOverview(studio)} test={test} />
    </section>
  );
}
