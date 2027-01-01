"use client";

import { Button, buttonClasses } from "@/components/ui/button";
import { PendingLink } from "@/components/pending-link";
import { usePortalLinkSend } from "./use-portal-link-send";

const NOTE = "w-0 min-w-full text-[11px] leading-snug";

export function ProfilePortalLinkButton({
  clientId,
  clientHasEmail,
  portalEnabled,
}: {
  clientId: string;
  clientHasEmail: boolean;
  portalEnabled: boolean;
}) {
  const { pending, hint, send } = usePortalLinkSend(clientId);

  if (!portalEnabled) {
    return (
      <div data-testid="profile-portal-link" className="flex flex-col gap-1">
        <Button type="button" variant="secondary" disabled aria-describedby="profile-portal-link-note">
          Send portal link
        </Button>
        <p id="profile-portal-link-note" data-testid="profile-portal-link-off" className={`${NOTE} text-fg-muted`}>
          Client portal is off for your studio.
        </p>
      </div>
    );
  }

  if (!clientHasEmail) {
    return (
      <div data-testid="profile-portal-link" className="flex flex-col">
        <PendingLink
          href={`/clients/${clientId}/edit`}
          pendingLabel="Opening the client editor…"
          data-testid="profile-portal-link-add-email"
          aria-describedby="profile-portal-link-no-email"
          className={buttonClasses({ variant: "secondary" })}
        >
          Add email for portal
        </PendingLink>
        <span id="profile-portal-link-no-email" className="sr-only">No email on file, so no portal link can be sent.</span>
      </div>
    );
  }

  return (
    <div data-testid="profile-portal-link" className="flex flex-col">
      <Button
        type="button"
        variant="secondary"
        pending={pending}
        onClick={send}
        data-testid="profile-send-portal-link"
      >
        Send portal link
      </Button>
      <p aria-live="polite" className={NOTE}>
        {hint.kind === "sent" && (
          <span data-testid="profile-portal-link-sent" className="mt-1 block text-success-fg">
            Portal link sent.
          </span>
        )}
        {hint.kind === "error" && (
          <span data-testid="profile-portal-link-error" className="mt-1 block text-danger-fg">
            {hint.message}
          </span>
        )}
      </p>
    </div>
  );
}
