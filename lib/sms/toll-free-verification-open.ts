import type { SenderApproval, SenderStatus } from "./sender-status";

const VERIFICATION_OPEN_WHILE_ACTIVE: ReadonlySet<SenderApproval> = new Set(["not_filed", "rejected", "needs_changes", "pending"]);

export function tollFreeVerificationOpen(senderStatus: SenderStatus, approval: SenderApproval): boolean {
  return senderStatus === "awaiting_verification" || (senderStatus === "active" && VERIFICATION_OPEN_WHILE_ACTIVE.has(approval));
}
