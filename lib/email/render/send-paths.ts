import { buildPortalMessageNotificationEmail } from "@/lib/email/templates/portal-message-notification";
import { clientEmailData, type SendStudio } from "./send-data";
import { resolveClientEmail, type ResolvedEmail, type SnapshotReader } from "./send-resolver";

type Studio = SendStudio & { id: string };

export function portalMessageEmail(studio: Studio, portalLoginUrl: string, read?: SnapshotReader): Promise<ResolvedEmail> {
  return resolveClientEmail({
    studioId: studio.id,
    templateKey: "portal_message",
    fallback: buildPortalMessageNotificationEmail({ studioName: studio.name, portalLoginUrl }),
    data: () => clientEmailData({ studio, clientName: null, actions: { openPortal: portalLoginUrl } }),
    read,
  });
}
