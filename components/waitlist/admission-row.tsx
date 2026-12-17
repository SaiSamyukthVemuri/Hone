import { buttonClasses } from "@/components/ui/button";
import { cx } from "@/components/ui/control-base";
import type { AdmissionContext, WaitlistEntryStatus } from "@/lib/waitlist/admission-model";
import {
  controlState,
  entryActionSurface,
  normalizeInvitationContext,
  practitionerStatusDetail,
  practitionerStatusLabel,
  waitlistDomId,
  type PractitionerActionItem,
} from "@/lib/waitlist/b4-invitation-draft";
import {
  CANCEL_CAN_BE_RETURNED,
  RESEND_MINTS_A_NEW_LINK,
  RETURN_TO_WAITLIST_NOTE,
  type AdapterCapabilities,
} from "@/lib/waitlist/invite-to-book-contract";

export type AdmissionEntry = {
  id: string;
  name: string;
  email: string;
  availabilityLabel: string | null;
  waitingDays: number;
  status: WaitlistEntryStatus;
  invitation?: AdmissionContext;
};

function StatusPill({
  status,
  context,
}: {
  status: WaitlistEntryStatus;
  context: AdmissionContext | undefined;
}) {
  const emphasised = status === "invited" || status === "expired";
  return (
    <span
      data-testid="admission-status"
      className={cx(
        "inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium",
        emphasised ? "border-accent text-accent" : "border-line-strong text-fg-muted",
      )}
    >
      {practitionerStatusLabel(status, context)}
    </span>
  );
}

export function waitingLabel(days: number): string {
  if (days <= 0) return "Joined today";
  if (days === 1) return "Waiting 1 day";
  return `Waiting ${days} days`;
}

function ActionControl({
  entryId,
  item,
  capabilities,
  variant,
  note,
}: {
  entryId: string;
  item: PractitionerActionItem;
  capabilities: AdapterCapabilities | null;
  variant: "primary" | "secondary";
  note?: string;
}) {
  const state = controlState(item, capabilities);
  const reasonId = state.reason ? waitlistDomId(entryId, `reason-${item.action}`) : undefined;
  const noteId = note ? waitlistDomId(entryId, `note-${item.action}`) : undefined;
  const describedBy = [reasonId, noteId].filter(Boolean).join(" ") || undefined;

  return (
    <div className="flex w-full flex-col gap-1">
      <button
        type="button"
        disabled={state.disabled}
        data-testid={`admission-action-${item.action}`}
        aria-describedby={describedBy}
        className={cx(
          buttonClasses({
            variant,
            size: variant === "primary" ? "md" : "sm",
            fullWidth: true,
          }),
          variant === "secondary" && "sm:w-auto",
        )}
      >
        {item.label}
      </button>
      {state.reason && (
        <span
          id={reasonId}
          data-testid={`admission-reason-${item.action}`}
          className="text-xs leading-snug text-fg-muted"
        >
          {state.reason}
        </span>
      )}
      {note && (
        <span
          id={noteId}
          data-testid={`admission-note-${item.action}`}
          className="text-xs leading-snug text-fg-muted"
        >
          {note}
        </span>
      )}
    </div>
  );
}

function DestructiveDisclosure({
  entryId,
  entryName,
  item,
  capabilities,
}: {
  entryId: string;
  entryName: string;
  item: PractitionerActionItem;
  capabilities: AdapterCapabilities | null;
}) {
  const state = controlState(item, capabilities);
  const reasonId = state.reason ? waitlistDomId(entryId, `reason-${item.action}`) : undefined;

  if (state.disabled) {
    return (
      <div className="flex w-full flex-col gap-1 sm:w-auto">
        <button
          type="button"
          disabled
          data-testid={`admission-action-${item.action}`}
          aria-describedby={reasonId}
          className={cx(
            buttonClasses({ variant: "secondary", size: "sm", fullWidth: true }),
            "sm:w-auto",
          )}
        >
          {item.label}
        </button>
        {state.reason && (
          <span
            id={reasonId}
            data-testid={`admission-reason-${item.action}`}
            className="text-xs leading-snug text-fg-muted"
          >
            {state.reason}
          </span>
        )}
      </div>
    );
  }

  const consequence =
    item.action === "cancel_invitation"
      ?
        `The booking link stops working straight away. ${entryName} will be set aside and will not be active on the waitlist until you return them to it. ${CANCEL_CAN_BE_RETURNED}`
      : `${entryName} is taken off the waitlist and loses their place in the queue. This cannot be undone.`;

  return (
    <details className="w-full sm:w-auto" data-testid={`admission-confirm-${item.action}`}>
      <summary
        data-testid={`admission-action-${item.action}`}
        className={cx(
          buttonClasses({ variant: "secondary", size: "sm", fullWidth: true }),
          "sm:w-auto",
        )}
      >
        {item.label}
      </summary>
      <div className="mt-2 flex flex-col gap-2 rounded-md border border-line-strong p-3">
        <p className="text-sm leading-snug text-fg">{consequence}</p>
        <button
          type="button"
          data-testid={`admission-confirm-submit-${item.action}`}
          className={buttonClasses({ variant: "danger", size: "sm", fullWidth: true })}
        >
          {item.label}
        </button>
      </div>
    </details>
  );
}

export function AdmissionActions({
  entryId,
  entryName,
  status,
  context,
  capabilities = null,
}: {
  entryId: string;
  entryName: string;
  status: WaitlistEntryStatus;
  context?: AdmissionContext | undefined;
  capabilities?: AdapterCapabilities | null;
}) {
  const surface = entryActionSurface(status, context);
  if (!surface.primary && surface.secondary.length === 0) return null;

  const facts = normalizeInvitationContext(status, context);
  const liveLinkExists =
    status === "invited" &&
    !facts.invitationFactsUnknown &&
    !facts.invitationRedeemed &&
    facts.invitationElapsed !== true;

  return (
    <div className="flex w-full flex-col gap-2" data-testid="admission-actions">
      {surface.primary && (
        <ActionControl
          entryId={entryId}
          item={surface.primary}
          capabilities={capabilities}
          variant="primary"
          note={surface.primary.action === "return_to_waitlist" ? RETURN_TO_WAITLIST_NOTE : undefined}
        />
      )}
      {surface.secondary.length > 0 && (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start">
          {surface.secondary.map((item) =>
            item.destructive ? (
              <DestructiveDisclosure
                key={item.action}
                entryId={entryId}
                entryName={entryName}
                item={item}
                capabilities={capabilities}
              />
            ) : (
              <ActionControl
                key={item.action}
                entryId={entryId}
                item={item}
                capabilities={capabilities}
                variant="secondary"
                note={
                  item.action === "resend_invitation" && liveLinkExists
                    ? RESEND_MINTS_A_NEW_LINK
                    : item.action === "return_to_waitlist"
                      ? RETURN_TO_WAITLIST_NOTE
                      : undefined
                }
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function AdmissionRow({
  entry,
  capabilities = null,
}: {
  entry: AdmissionEntry;
  capabilities?: AdapterCapabilities | null;
}) {
  const context = entry.invitation;
  return (
    <li
      data-testid="admission-row"
      data-entry-id={entry.id}
      className="flex flex-col gap-3 border-b border-line px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-words font-medium text-fg">{entry.name}</span>
          <StatusPill status={entry.status} context={context} />
        </div>
        {entry.availabilityLabel && (
          <span
            data-testid="admission-availability"
            className="break-words text-sm text-fg"
          >
            {entry.availabilityLabel}
          </span>
        )}
        <span
          data-testid="admission-standing"
          className="text-sm leading-snug text-fg-muted"
        >
          {entry.status === "waiting"
            ? waitingLabel(entry.waitingDays)
            : practitionerStatusDetail(entry.status, context)}
        </span>
        <span className="break-words text-xs text-fg-muted">{entry.email}</span>
      </div>

      <div className="w-full sm:max-w-xs">
        <AdmissionActions
          entryId={entry.id}
          entryName={entry.name}
          status={entry.status}
          context={context}
          capabilities={capabilities}
        />
      </div>
    </li>
  );
}
