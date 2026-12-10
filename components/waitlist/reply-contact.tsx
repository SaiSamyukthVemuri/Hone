"use client";

import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { WaitlistNavLink } from "@/components/waitlist/waitlist-nav-link";
import { useState } from "react";
import { buttonClasses } from "@/components/ui/button";
import { formatPhoneForDisplay, mailtoHref, telHref, type ReplyContact } from "@/lib/waitlist/reply-contact-pure";

const ACTION = buttonClasses({ variant: "secondary", size: "sm", className: "inline-flex min-w-[5rem] items-center justify-center" });

function CopyButton({ value, label, name }: { value: string; label: string; name: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <button
      type="button"
      className={ACTION}
      aria-label={state === "idle" ? name : undefined}
      onClick={() => void (async () => {
        try {
          await navigator.clipboard.writeText(value);
          setState("copied");
        } catch {
          setState("failed");
        }
      })()}
    >
      {state === "copied" ? "Copied" : state === "failed" ? "Couldn’t copy" : label}
    </button>
  );
}

function Row({ children, actions, testId }: { children: React.ReactNode; actions: React.ReactNode; testId: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1" data-testid={testId}>
      <div className="min-w-0 flex-1 basis-48 break-words [overflow-wrap:anywhere]">{children}</div>
      <div className="flex shrink-0 items-center gap-2">{actions}</div>
    </div>
  );
}

export function ReplyContactDetails({
  entryId,
  contact,
  showEntryLink = true,
}: {
  entryId: string;
  contact: ReplyContact | null;
  showEntryLink?: boolean;
}) {
  const entryHref = `${WAITLIST_PATH}#entry-${entryId}`;
  if (contact === null) {
    return (
      <p role="status" className="mt-2 text-neutral-600" data-testid="reply-contact-unavailable">
        We couldn&rsquo;t load this person&rsquo;s contact details just now.
      </p>
    );
  }
  if (contact.kind === "gone") {
    return (
      <p className="mt-2 text-neutral-600" data-testid="reply-contact-gone">
        This waitlist entry no longer exists, so there are no contact details to show.
      </p>
    );
  }
  const tel = contact.phone ? telHref(contact.phone) : null;
  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="reply-contact" data-entry-id={entryId}>
      {contact.email ? (
        <Row
          testId="reply-contact-email"
          actions={
            <>
              <a className={ACTION} href={mailtoHref(contact.email)}>
                Email
              </a>
              <CopyButton value={contact.email} label="Copy" name="Copy email" />
            </>
          }
        >
          <span>{contact.email}</span>
        </Row>
      ) : (
        <Row testId="reply-contact-email" actions={null}>
          <span className="text-neutral-600">No email on this entry</span>
        </Row>
      )}
      {contact.phone ? (
        <Row
          testId="reply-contact-phone"
          actions={
            <>
              {tel && (
                <a className={ACTION} href={tel}>
                  Call
                </a>
              )}
              <CopyButton value={contact.phone} label="Copy" name="Copy phone" />
            </>
          }
        >
          <span>{formatPhoneForDisplay(contact.phone)}</span>
        </Row>
      ) : (
        <Row testId="reply-contact-phone" actions={null}>
          <span className="text-neutral-600">No phone number on this entry</span>
        </Row>
      )}
      {showEntryLink && (
        <WaitlistNavLink className="inline-flex min-h-[44px] items-center self-start underline" href={entryHref}>
          Open this waitlist entry
        </WaitlistNavLink>
      )}
    </div>
  );
}
