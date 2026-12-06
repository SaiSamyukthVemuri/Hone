"use client";

import type { InvitationRole } from "@/lib/types/database";
import { hasTeamSeat, type TeamSeats } from "@/lib/subscriptions/team-seats";
import { useState, useTransition } from "react";
import { useUnsavedChangesGuard } from "@/components/settings/unsaved-changes";
import { invitePractitionerAction } from "./actions";
import { fieldControlClass } from "@/components/ui/field";
import { CopyButton } from "@/components/copy-button";
import { FRONT_DESK_FULL_MESSAGE, FRONT_DESK_OFF_MESSAGE } from "@/lib/team-seats/errors";

type Status =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "error"; message: string }
  | { kind: "success"; email: string };

// Built from the app's own origin (never a hard-coded host), and says the invitee accepts: acceptance is explicit.
export function buildShareMessage(email: string, origin: string): string {
  const base = origin.replace(/\/+$/, "");
  return `Tell ${email}: go to ${base}, click Sign in, and use ${email}. You will then be asked to accept the invitation to join the team.`;
}

// "unknown" (could not be read) and "available" leave the choice open: the database refuses a receptionist invitation when the Front Desk is off
// or no seat is free (0390), so this prop only decides what to OFFER and what to say.
export type ReceptionistInvites = "available" | "off" | "full" | "unknown";

export function InviteForm({
  seats = null,
  deskEnabled = false,
  receptionistInvites = "unknown",
  origin = "",
}: {
  seats?: TeamSeats | null;
  deskEnabled?: boolean;
  receptionistInvites?: ReceptionistInvites;
  origin?: string;
}) {
  // With the platform desk off (HONE_RECEPTIONIST_DESK_ENABLED) the role is not offered at all; with it on, the studio's own switch and seats decide.
  // A plan with no receptionist seat (#1878: Solo) does not offer it either.
  const deskRefuses = receptionistInvites === "off" || receptionistInvites === "full";
  const canInvitePractitioner = !seats || hasTeamSeat(seats, "practitioner");
  const showReceptionist = deskEnabled && (!seats || seats.receptionist_limit > 0);
  const canInviteReceptionist = showReceptionist && !deskRefuses && (!seats || hasTeamSeat(seats, "receptionist"));
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const defaultRole = canInvitePractitioner ? "practitioner" : "receptionist";
  const [chosenRole, setRole] = useState<InvitationRole | null>(null);
  const role = chosenRole ?? defaultRole;
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [, startTransition] = useTransition();
  // Typed-but-unsent invitation details count as unsaved edits.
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
      setStatus({ kind: "success", email: result.email });
      setEmail("");
      setDisplayName("");
      setRole(null);
    });
  }

  if (status.kind === "success") {
    const message = buildShareMessage(status.email, origin);
    return (
      <div className="flex flex-col gap-3 rounded-md border border-neutral-200 bg-neutral-50 p-4 dark:border-neutral-800 dark:bg-neutral-900">
        <p className="text-sm font-medium">Invite created for {status.email}.</p>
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
          {sending ? "Sending" : "Create invite"}
        </button>
        {status.kind === "error" && (
          <span className="text-sm text-red-600 dark:text-red-400">
            {status.message}
          </span>
        )}
      </div>
    </form>
  );
}
