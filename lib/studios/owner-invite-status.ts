import { hasLivePendingInvitation, type PendingOwnerInviteRow } from "./owner-invite-conflict";

export type OwnerInviteStatus = "accepted" | "pending" | "expired" | "cancelled" | "none";
export type OwnerInviteRow = PendingOwnerInviteRow & { status: string };

export const OWNER_INVITE_LABELS: Record<OwnerInviteStatus, string> = {
  accepted: "Accepted",
  pending: "Pending",
  expired: "Expired",
  cancelled: "Cancelled",
  none: "None",
};

// Constraint: a lapsed co-owner invitation must not read as the state of a studio whose owner has joined.
export function ownerInviteStatus(rows: readonly OwnerInviteRow[], now: Date, ownerJoined = false): OwnerInviteStatus {
  const pending = rows.filter((row) => row.status === "pending");
  if (rows.some((row) => row.status === "accepted")) return "accepted";
  if (hasLivePendingInvitation(pending, now)) return "pending";
  if (ownerJoined) return "none";
  if (pending.length > 0 || rows.some((row) => row.status === "expired")) return "expired";
  return rows.some((row) => row.status === "revoked") ? "cancelled" : "none";
}

export function ownerInviteEnded(status: OwnerInviteStatus): boolean {
  return status === "expired" || status === "cancelled";
}
