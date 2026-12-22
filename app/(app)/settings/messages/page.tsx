import { buildMessagesOverview } from "@/lib/messages/overview";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { OwnerOnlyNotice, SettingsViewHeading, STUDIO_WIDE_SCOPE } from "@/components/settings/view-heading";
import { MessagesOverview } from "./MessagesOverview";

export const metadata = { title: "Client messages" };

export default async function ClientMessagesPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can see and change client messages.</OwnerOnlyNotice>;
  }

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Client messages" scope={STUDIO_WIDE_SCOPE}>
        Every email and text your studio sends to clients, and when. Texts are set up under{" "}
        <PendingLink href="/settings/integrations/text-messaging" pendingLabel="Opening text-message setup…" className="underline">
          Text messages
        </PendingLink>
        . A message with no text choice in its row goes by email only. Open Edit to preview an email or send a test.
      </SettingsViewHeading>
      <div>
        <PendingLink href="/settings/messages/email-templates" pendingLabel="Opening email templates…" className={buttonClasses({ variant: "secondary", size: "sm" })}>
          Email templates
        </PendingLink>
      </div>
      <MessagesOverview overview={buildMessagesOverview(studio)} />
    </section>
  );
}
