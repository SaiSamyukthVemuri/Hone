import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { clientPortraitEnabled } from "@/lib/images/portrait-policy";

export function ClientPhotoSettingsLink({ clientId }: { clientId: string }) {
  if (!clientPortraitEnabled()) return null;

  return (
    <PendingLink
      href={`/clients/${clientId}/images`}
      pendingLabel="Opening identification photo settings…"
      className={buttonClasses({ variant: "secondary", className: "mt-4" })}
    >
      Manage identification photo
    </PendingLink>
  );
}
