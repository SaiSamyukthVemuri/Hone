import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hasLivePendingInvitation } from "@/lib/studios/owner-invite-conflict";

const NOW = new Date("2026-12-09T12:00:00Z");
const LATER = "2026-12-20T12:00:00Z";
const EARLIER = "2026-12-01T12:00:00Z";

describe("admin new-studio owner check under per-studio pending invitations (0447)", () => {
  it("an address pending at two studios is a list of two rows, not an error, and still blocks while one is live", () => {
    expect(hasLivePendingInvitation([{ expires_at: LATER }, { expires_at: LATER }], NOW)).toBe(true);
    expect(hasLivePendingInvitation([{ expires_at: EARLIER }, { expires_at: LATER }], NOW)).toBe(true);
  });

  it("ignores expired rows that the sweeper has not reached yet", () => {
    expect(hasLivePendingInvitation([{ expires_at: EARLIER }, { expires_at: EARLIER }], NOW)).toBe(false);
    expect(hasLivePendingInvitation([{ expires_at: NOW.toISOString() }], NOW)).toBe(false);
  });

  it("no pending rows means no conflict; a row from before 0447 (no expires_at) counts as live", () => {
    expect(hasLivePendingInvitation([], NOW)).toBe(false);
    expect(hasLivePendingInvitation(null, NOW)).toBe(false);
    expect(hasLivePendingInvitation([{}], NOW)).toBe(true);
    expect(hasLivePendingInvitation([{ expires_at: null }], NOW)).toBe(true);
  });

  it("the action reads every pending row (no maybeSingle), passes them to the check, and never shows raw error text", () => {
    const src = readFileSync("app/admin/studios/new/actions.ts", "utf8");
    const i = src.indexOf('.from("pending_invitations")');
    const query = src.slice(i, src.indexOf(";", i));
    expect(query).toContain('.eq("status", "pending")');
    expect(query).not.toContain("maybeSingle");
    expect(src).toContain("hasLivePendingInvitation(pendingInvites, new Date())");
    expect(src).not.toMatch(/dupErr\.message/);
  });
});
