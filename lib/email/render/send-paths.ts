import { buildPortalMessageNotificationEmail } from "@/lib/email/templates/portal-message-notification";
import { clientEmailData, type SendStudio } from "./send-data";
import { resolveClientEmail, type ResolvedEmail, type SnapshotReader } from "./send-resolver";
import { recipientCommunicationName, type EmailRecipient } from "@/lib/clients/communication-name-loader";

type Studio = SendStudio & { id: string };

export async function portalMessageEmail(studio: Studio, portalLoginUrl: string, read?: SnapshotReader, recipient?: EmailRecipient): Promise<ResolvedEmail> {
  const clientName = await recipientCommunicationName(studio.id, recipient);
  return resolveClientEmail({
    studioId: studio.id,
    templateKey: "portal_message",
    fallback: buildPortalMessageNotificationEmail({ studioName: studio.name, portalLoginUrl }),
    data: () => clientEmailData({ studio, clientName, actions: { openPortal: portalLoginUrl } }),
    read,
  });
}
