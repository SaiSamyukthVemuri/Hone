import type { ComponentProps, ReactNode } from "react";
import { PendingLink } from "@/components/pending-link";
import { PortalMessagesCard } from "@/components/portal-messages-card";
import { ProfileKeyValue, ProfilePanel, PROFILE_TEXT_ACTION } from "@/components/profile-panel";
import { buttonClasses } from "@/components/ui/button";
import { PortalAccessCard } from "../../PortalAccessCard";
import { SplitWide, TabContent, TabTop } from "./tab-layout";

export type MessagesTabProps = {
  clientId: string;
  email: string | null;
  phone: string | null;
  intakeStatus: "none" | "in_progress" | "submitted" | "reviewed";
  textConsentCard?: ReactNode;
  portalAccess: ComponentProps<typeof PortalAccessCard>;
  portalMessages: ComponentProps<typeof PortalMessagesCard>;
};

export function MessagesTab({ clientId, email, phone, intakeStatus, textConsentCard, portalAccess, portalMessages }: MessagesTabProps) {
  const hasEmail = !!email && email.length > 0;
  return (
    <TabContent testId="profile-messages-tab">
      <TabTop title="Messages" description="Client portal access and conversation history." />
      <SplitWide
        asideLabel="Client portal and contact details"
        main={
          <>
            {textConsentCard}
            <PortalMessagesCard {...portalMessages} />
            <ProfilePanel
              title="Intake communication"
              description={
                intakeStatus === "none"
                  ? "No intake on file. A link is sent automatically with each booking confirmation."
                  : intakeStatus === "in_progress"
                    ? "Intake started, not yet submitted. Resend the link from Health & Forms."
                    : "Intake submitted. Review it from Health & Forms."
              }
              testId="messages-intake-communication"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="min-w-0 text-xs text-fg-muted [overflow-wrap:anywhere]">{hasEmail ? email : "No email on file"}</span>
                <PendingLink
                  href={`/clients/${clientId}?tab=health`}
                  pendingLabel="Opening Health & Forms…"
                  className={buttonClasses({ variant: "secondary", size: "sm", className: "shrink-0" })}
                >
                  Intake options
                </PendingLink>
              </div>
            </ProfilePanel>
          </>
        }
        aside={
          <>
            <PortalAccessCard {...portalAccess} />
            <ProfilePanel
              side
              title="Contact details"
              testId="messages-contact-details"
            >
              <dl className="grid gap-[11px]">
                <ProfileKeyValue label="Email">{hasEmail ? email : "Not recorded"}</ProfileKeyValue>
                <ProfileKeyValue label="Phone">{phone || "Not recorded"}</ProfileKeyValue>
              </dl>
              <PendingLink
                href={`/clients/${clientId}/edit`}
                pendingLabel="Opening the client editor…"
                className={`${PROFILE_TEXT_ACTION} mt-2 w-fit justify-start text-fg`}
              >
                Edit contact
              </PendingLink>
            </ProfilePanel>
          </>
        }
      />
    </TabContent>
  );
}
