import { describe, expect, it } from "vitest";
import { listTeamInvitations, planInvitation, sameAddress } from "@/lib/team/invitation-plan";
import type { PendingInvitation } from "@/lib/types/database";

const NOW = new Date("2026-12-20T12:00:00Z");
const LATER = "2026-12-30T12:00:00Z";
const EARLIER = "2026-12-19T12:00:00Z";

describe("planInvitation: what an owner's invite does to the studio's open invitation for that address", () => {
  it("no open invitation: a new one", () => {
    expect(planInvitation(null, "practitioner", NOW)).toEqual({ kind: "new" });
  });

  it("before 0447 (no expires_at) an open invitation refuses, whatever the role, exactly as today", () => {
    expect(planInvitation({ id: "a", role: "practitioner" }, "practitioner", NOW)).toEqual({ kind: "refuse_pending", role: "practitioner" });
    expect(planInvitation({ id: "a", role: "practitioner", expires_at: null }, "owner", NOW)).toEqual({ kind: "refuse_pending", role: "practitioner" });
  });

  it("an open invitation past expires_at, not yet swept, is replaced, with the role the owner chose now", () => {
    expect(planInvitation({ id: "a", role: "practitioner", expires_at: EARLIER }, "receptionist", NOW)).toEqual({ kind: "replace_expired", id: "a" });
    expect(planInvitation({ id: "a", role: "practitioner", expires_at: NOW.toISOString() }, "practitioner", NOW)).toEqual({ kind: "replace_expired", id: "a" });
  });

  it("a live invitation for the same role is refreshed in place, so no second pending row is created", () => {
    expect(planInvitation({ id: "a", role: "practitioner", expires_at: LATER }, "practitioner", NOW)).toEqual({ kind: "refresh", id: "a", displayName: null });
    expect(planInvitation({ id: "a", role: "practitioner", expires_at: LATER, display_name: "Invited" }, "practitioner", NOW)).toEqual({ kind: "refresh", id: "a", displayName: "Invited" });
  });

  it("a live invitation for another role is refused; the owner revokes it to change the role", () => {
    expect(planInvitation({ id: "a", role: "practitioner", expires_at: LATER }, "owner", NOW)).toEqual({ kind: "refuse_pending", role: "practitioner" });
  });
});

let seq = 0;
function row(over: Partial<PendingInvitation>): PendingInvitation {
  seq += 1;
  return {
    id: `inv-${seq}`,
    studio_id: "s",
    email: "person@example.test",
    invited_by: null,
    role: "practitioner",
    display_name: null,
    status: "pending",
    created_at: `2026-12-${String(seq).padStart(2, "0")}T00:00:00Z`,
    accepted_at: null,
    ...over,
  };
}
const shown = (rows: PendingInvitation[]) =>
  listTeamInvitations(rows, NOW).map(({ invitation, expired }) => [invitation.id, expired]);

describe("listTeamInvitations: the team page shows an expired invitation as expired, not pending", () => {
  it("before 0447 every pending row is listed as waiting, and nothing else is", () => {
    const a = row({ email: "a@example.test" });
    const b = row({ email: "b@example.test", status: "accepted" });
    const c = row({ email: "c@example.test", status: "revoked" });
    expect(shown([a, b, c])).toEqual([[a.id, false]]);
  });

  it("a pending row past expires_at is listed as expired; one before it is waiting", () => {
    const live = row({ email: "a@example.test", expires_at: LATER });
    const overdue = row({ email: "b@example.test", expires_at: EARLIER });
    expect(shown([live, overdue])).toEqual([[live.id, false], [overdue.id, true]]);
  });

  it("a swept row stays listed as expired while it is the address's newest invitation, for 30 days", () => {
    const swept = row({ email: "a@example.test", status: "expired", expires_at: EARLIER });
    const old = row({ email: "b@example.test", status: "expired", expires_at: "2026-11-01T00:00:00Z" });
    expect(shown([swept, old])).toEqual([[swept.id, true]]);
  });

  it("a re-invite, an acceptance or a revoke after the expiry hides the expired row", () => {
    for (const status of ["pending", "accepted", "revoked"] as const) {
      const swept = row({ email: "A@example.test", status: "expired", expires_at: EARLIER });
      const next = row({ email: "a@example.test", status, expires_at: LATER });
      expect(shown([next, swept]), status).toEqual(status === "pending" ? [[next.id, false]] : []);
    }
  });
});

describe("sameAddress", () => {
  it("is exact apart from letter case and surrounding space; LIKE wildcards are plain characters", () => {
    expect(sameAddress(" Person@Example.TEST ", "person@example.test")).toBe(true);
    for (const [a, b] of [["alice@x.test", "a*e@x.test"], ["alice@x.test", "a%e@x.test"], ["axb@x.test", "a_b@x.test"], ["ab@x.test", "a\\b@x.test"]]) {
      expect(sameAddress(a, b), b).toBe(false);
    }
    expect(sameAddress(null, "a@x.test")).toBe(false);
  });
});
