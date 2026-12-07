import "server-only";
import { createHash } from "crypto";

export function hasAnyPolicy(input: {
  cancellationPolicyText: string | null | undefined;
  noShowPolicyText: string | null | undefined;
}): boolean {
  const c = (input.cancellationPolicyText ?? "").trim();
  const n = (input.noShowPolicyText ?? "").trim();
  return c.length > 0 || n.length > 0;
}

export type PolicySnapshotInput = {
  cancellationPolicyText: string | null | undefined;
  noShowPolicyText: string | null | undefined;
};

export type PolicySnapshot = {
  cancellationPolicyTextSnapshot: string;
  noShowPolicyTextSnapshot: string;
  policySnapshotHash: string;
};

export function buildPolicySnapshot(
  input: PolicySnapshotInput,
): PolicySnapshot {
  const cancellationPolicyTextSnapshot = input.cancellationPolicyText ?? "";
  const noShowPolicyTextSnapshot = input.noShowPolicyText ?? "";
  const canonical = `${cancellationPolicyTextSnapshot}\n---\n${noShowPolicyTextSnapshot}`;
  const policySnapshotHash = createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex");
  return {
    cancellationPolicyTextSnapshot,
    noShowPolicyTextSnapshot,
    policySnapshotHash,
  };
}
