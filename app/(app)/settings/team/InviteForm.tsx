"use client";

import type { InvitationRole } from "@/lib/types/database";
import { hasTeamSeat, type TeamSeats } from "@/lib/subscriptions/team-seats";
import { useState, useTransition } from "react";
import { useEarlyAnswer } from "@/lib/forms/early-answers";
import { useUnsavedChangesGuard } from "@/components/settings/unsaved-changes";
import { invitePractitionerAction } from "./actions";
import { fieldControlClass } from "@/components/ui/field";
import { CopyButton } from "@/components/copy-button";
import { FRONT_DESK_FULL_MESSAGE, FRONT_DESK_OFF_MESSAGE } from "@/lib/team-seats/errors";

type Status =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "error"; message: string }
  | { kind: "success"; email: string; emailed: boolean };

function buildShareMessage(email: string, origin: string): string {
  return `I've invited you to join our studio on Hone. Go to ${origin}/login and sign in with ${email}. Then accept the invitation to join the team.`;
}

export type ReceptionistInvites = "available" | "off" | "full" | "unknown";

export function InviteForm({
  seats = null,
  receptionistInvites = "unknown",
  signInOrigin,
}: {
  seats?: TeamSeats | null;
  receptionistInvites?: ReceptionistInvites;
  signInOrigin: string;
}) {
  const deskRefuses = receptionistInvites === "off" || receptionistInvites === "full";
  const canInvitePractitioner = !seats || hasTeamSeat(seats, "practitioner");
  const showReceptionist = !seats || seats.receptionist_limit > 0;
  const canInviteReceptionist = showReceptionist && !deskRefuses && (!seats || hasTeamSeat(seats, "receptionist"));
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const defaultRole = canInvitePractitioner ? "practitioner" : "receptionist";
  const [chosenRole, setRole] = useState<InvitationRole | null>(null);
  const role = chosenRole ?? defaultRole;
  const emailField = useEarlyAnswer<HTMLInputElement>((field) => { if (field.value) setEmail(field.value); });
  const nameField = useEarlyAnswer<HTMLInputElement>((field) => { if (field.value) setDisplayName(field.value); });
  const roleField = useEarlyAnswer<HTMLSelectElement>((field) => { if (field.value !== defaultRole) setRole(field.value as InvitationRole); });
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [, startTransition] = useTransition();
  useUnsavedChangesGuard(
    "team-invite",
    status.kind !== "success" &&
      (email !== "" || displayName !== "" || (chosenRole !== null && chosenRole !== defaultRole)),
  );

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStatus({ kind: "sending" });

    const fd = new FormData();
    fd.set("email", email);
    fd.set("display_name", displayName);
    fd.set("role", role);

    startTransition(async () => {
      const result = await invitePractitionerAction(fd);
      if (!result.ok) {
        setStatus({ kind: "error", message: result.error });
        return;
      }
      setStatus({ kind: "success", email: result.email, emailed: result.emailed });
      setEmail("");
      setDisplayName("");
      setRole(null);
    });
  }

  if (status.kind === "success") {
    const message = buildShareMessage(status.email, signInOrigin);
    return (
      <div className="flex flex-col gap-3 rounded-md border border-neutral-200 bg-neutral-50 p-4 dark:border-neutral-800 dark:bg-neutral-900">
        <div role="status" className="flex flex-col gap-1">
          <p className="text-sm font-medium">Invite created for {status.email}.</p>
          <p className="text-sm text-neutral-600 dark:text-neutral-300">
            {status.emailed
              ? "We emailed them a sign-in link. You can also send them the message below."
              : "We could not confirm that the invitation email was sent. Send them the message below yourself."}
          </p>
        </div>
        <pre id="invite-share-message" className="whitespace-pre-wrap break-words rounded-md border border-neutral-200 bg-white p-3 text-sm leading-[1.55] text-neutral-800 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-200">
{message}
        </pre>
        <div className="flex flex-wrap items-center gap-3">
          <CopyButton
            value={message}
            label="Copy message"
            selectTargetId="invite-share-message"
          />
          <button
            type="button"
            onClick={() => setStatus({ kind: "idle" })}
            className="text-sm text-neutral-600 hover:underline dark:text-neutral-400"
          >
            Send another invite
          </button>
        </div>
      </div>
    );
  }

  if (!canInvitePractitioner && !canInviteReceptionist) {
    return <p className="text-sm">No team seats are available to invite. Review active members and pending invitations.</p>;
  }
  const sending = status.kind === "sending";
  const selectedRoleAvailable = role === "receptionist" ? canInviteReceptionist : canInvitePractitioner;

  return (
    <form onSubmit={handleSubmit} className="flex max-w-xl flex-col gap-4">
      <div className="grid gap-4 md:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">
            Email<span className="ml-1 text-red-500">*</span>
          </span>
          <input
            ref={emailField}
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="teammate@example.com"
            className={fieldControlClass({ fullWidth: false })}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">Display name</span>
          <input
            ref={nameField}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Optional"
            className={fieldControlClass({ fullWidth: false })}
          />
        </label>
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Role</span>
        <select
          ref={roleField}
          value={role}
          onChange={(e) =>
            setRole(e.target.value as InvitationRole)
          }
          className={fieldControlClass({ fullWidth: false, className: "max-w-xs" })}
        >
          <option value="practitioner" disabled={!canInvitePractitioner}>Practitioner</option>
          <option value="owner" disabled={!canInvitePractitioner}>Owner</option>
          {showReceptionist && (
            <option value="receptionist" disabled={!canInviteReceptionist}>
              Receptionist (front desk){receptionistInvites === "off" ? " - not switched on" : receptionistInvites === "full" ? " - no free seat" : ""}
            </option>
          )}
        </select>
        {showReceptionist && deskRefuses && (
          <span id="invite-role-desk-note" className="text-sm text-neutral-600 dark:text-neutral-400">
            {receptionistInvites === "off" ? FRONT_DESK_OFF_MESSAGE : FRONT_DESK_FULL_MESSAGE}
          </span>
        )}
      </label>
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={sending || !selectedRoleAvailable}
          className="rounded-md bg-neutral-900 px-5 py-3 text-base font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          {sending ? "Creating invite…" : "Create invite"}
        </button>
        {status.kind === "error" && (
          <span role="alert" className="text-sm text-red-600 dark:text-red-400">
            {status.message}
          </span>
        )}
      </div>
    </form>
  );
}
