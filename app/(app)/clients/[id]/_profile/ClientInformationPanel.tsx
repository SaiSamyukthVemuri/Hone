import type { ReactNode } from "react";
import { CopyButton } from "@/components/copy-button";
import { PendingLink } from "@/components/pending-link";
import { PROFILE_TEXT_ACTION, ProfileKeyValue, ProfilePanel } from "@/components/profile-panel";

function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

export function ClientInformationPanel({
  clientId,
  email,
  phone,
  address,
  pronouns,
  birthday,
  emergencyContactName,
  emergencyContactPhone,
  portalChanges,
}: {
  clientId: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  pronouns: string | null;
  birthday: ReactNode;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  portalChanges?: ReactNode;
}) {
  const hasContact = Boolean(email || phone || address);
  const hasEmergency = Boolean(emergencyContactName || emergencyContactPhone);
  return (
    <ProfilePanel
      side
      testId="profile-client-information"
      title="Client information"
      action={
        <PendingLink href={`/clients/${clientId}/edit`} pendingLabel="Opening the client editor…" className={PROFILE_TEXT_ACTION}>
          Edit
        </PendingLink>
      }
    >
      {portalChanges}
      {!hasContact && <p className="pb-3 text-[13px] text-fg-muted">No contact on file</p>}
      {hasContact && (
        <div data-testid="profile-contact" className="flex flex-col gap-1.5 pb-3 text-[13px]">
          {email && (
            <a href={`mailto:${email}`} className="inline-flex min-h-[28px] items-center gap-2 [overflow-wrap:anywhere] hover:underline">
              <MailIcon />
              {email}
            </a>
          )}
          {phone && (
            <div className="flex min-w-0 flex-wrap items-center gap-x-1">
              <a href={telHref(phone)} className="inline-flex min-h-[28px] min-w-0 flex-1 items-center gap-2 [overflow-wrap:anywhere] hover:underline">
                <PhoneIcon />
                <span className="min-w-0">{phone}</span>
              </a>
              <CopyButton value={phone} ariaLabel="Copy phone number" variant="quiet" size="sm" revealOnFail />
            </div>
          )}
          {address && (
            <p className="inline-flex items-start gap-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
              <MapIcon />
              {address}
            </p>
          )}
        </div>
      )}
      <dl className="flex flex-col gap-2.5 border-t border-line pt-3">
        {birthday}
        {pronouns && <ProfileKeyValue label="Pronouns">{pronouns}</ProfileKeyValue>}
        {hasEmergency && (
          <ProfileKeyValue label="Emergency contact">
            {emergencyContactName}
            {emergencyContactName && emergencyContactPhone && " · "}
            {emergencyContactPhone && (
              <a href={telHref(emergencyContactPhone)} className="underline underline-offset-2">
                {emergencyContactPhone}
              </a>
            )}
          </ProfileKeyValue>
        )}
      </dl>
    </ProfilePanel>
  );
}

const ICON = "size-3.5 shrink-0 text-fg-muted";

function MailIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={ICON} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="m22 7-10 6L2 7" />
    </svg>
  );
}

function PhoneIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={ICON} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
    </svg>
  );
}

function MapIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={`${ICON} mt-0.5`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z" />
      <circle cx="12" cy="10" r="3" />
    </svg>
  );
}
