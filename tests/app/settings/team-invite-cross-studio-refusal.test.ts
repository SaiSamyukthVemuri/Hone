import { describe, expect, it, vi } from "vitest";

const INVITEE = "invitee.synthetic@example.test";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/email/client", () => ({ getResendTransport: () => null, FROM_ADDRESS: "Hone <hello@hone.care>" }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: vi.fn(async () => ({
    practitioner: { id: "practitioner-1", role: "owner", display_name: "Owner", email: "owner@example.test" },
    studio: { id: "studio-1", name: "Synthetic Studio" },
  })),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => {
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "ilike"]) chain[m] = () => chain;
    chain.maybeSingle = async () => ({ data: null, error: null });
    chain.insert = async () => ({ error: { code: "23505", message: "duplicate key value violates unique constraint" } });
    return { from: () => chain };
  }),
}));

import { invitePractitionerAction } from "@/app/(app)/settings/team/actions";

async function inviteRefusedByAnotherStudiosPendingInvite(): Promise<string> {
  const fd = new FormData();
  fd.set("email", INVITEE);
  fd.set("role", "practitioner");
  const result = await invitePractitionerAction(fd);
  if (result.ok) throw new Error("expected a refusal");
  return result.error;
}

describe("inviting someone who holds an unanswered invitation at another studio", () => {
  it("does not tell this studio's owner that another studio invited the person", async () => {
    const message = await inviteRefusedByAnotherStudiosPendingInvite();
    expect(message).not.toMatch(/another studio|other studio/i);
  });

  it("gives a next step the owner can act on, not one the invitee cannot perform", async () => {
    const message = await inviteRefusedByAnotherStudiosPendingInvite();
    expect(message).not.toMatch(/revoke/i);
    expect(message).toMatch(/contact Hone/i);
    expect(message).toContain(INVITEE);
  });
});
