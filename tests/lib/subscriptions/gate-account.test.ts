import { describe, expect, it } from "vitest";
import { readGateAccount, type GateSupabase } from "@/lib/subscriptions/gate-account";

// Codex P2 (#2112): an account with 2+ pending invitations and no membership gets my_pending_invitation's
// 'ambiguous'. That is not a membership, so it must not block a purchase; the signup command decides. A failed read
// still fails closed. Synthetic ids only.

function fake(opts: { rows?: unknown[]; rowsError?: unknown; invitation?: unknown; invitationError?: unknown }): GateSupabase {
  const rows = { data: opts.rows ?? [], error: opts.rowsError ?? null };
  const q = { eq: () => q, limit: async () => rows };
  return {
    from: () => ({ select: () => q }),
    rpc: async () => ({ data: opts.invitation ?? null, error: opts.invitationError ?? null }),
  };
}

const OPEN = { receptionist: false, receptionistKind: null, ownerInvitationStudio: null };
const CLOSED = { receptionist: true, receptionistKind: null, ownerInvitationStudio: null };

describe("readGateAccount", () => {
  it("treats an ambiguous invitation result (2+ pending, no membership) as no membership: the purchase is allowed", async () => {
    expect(await readGateAccount(fake({ invitation: { status: "ambiguous" } }), "u1")).toEqual(OPEN);
  });

  it("CONTROL: no invitation is allowed", async () => {
    expect(await readGateAccount(fake({ invitation: { status: "no_invitation" } }), "u1")).toEqual(OPEN);
  });

  it("CONTROL: a failed invitation read still fails closed", async () => {
    expect(await readGateAccount(fake({ invitationError: { code: "XX000" } }), "u1")).toEqual(CLOSED);
  });

  it("CONTROL: a failed receptionist read still fails closed", async () => {
    expect(await readGateAccount(fake({ rowsError: { code: "XX000" }, invitation: { status: "ambiguous" } }), "u1")).toEqual(CLOSED);
  });

  it("CONTROL: an unrecognised invitation status still fails closed", async () => {
    expect(await readGateAccount(fake({ invitation: { status: "something_else" } }), "u1")).toEqual(CLOSED);
  });

  it("CONTROL: a receptionist row still wins over an ambiguous invitation", async () => {
    expect(await readGateAccount(fake({ rows: [{ id: "r1" }], invitation: { status: "ambiguous" } }), "u1")).toEqual({
      receptionist: true,
      receptionistKind: "row",
      ownerInvitationStudio: null,
    });
  });
});
