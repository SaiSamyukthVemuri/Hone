// HON-311 email 4 wiring: the withdrawn/removed notice is asked for only after the OWNER's own release or remove
// succeeded, never on a refusal, and never from claim, expire, requeue or close. The notice itself (switches, booked,
// stale, once-only) is proved in tests/lib/waitlist/client-notices.test.ts. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: () => {}, delete: () => {} }) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn((to: string) => { throw new Error(`NEXT_REDIRECT:${to}`); }) }));
vi.mock("@/lib/waitlist/entry-status-readback", () => ({ readEntryStatus: async () => ({ known: true, status: "waiting" }) }));
const notices: Array<Record<string, unknown>> = [];
vi.mock("@/lib/waitlist/client-notices", () => ({
  sendWaitlistWithdrawnNoticeSafely: async (a: Record<string, unknown>) => { notices.push(a); return "disabled"; },
}));

import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import {
  claimWaitlistEntryAction, closeUnbookedWaitlistInvitationAction, expireWaitlistInvitationAction,
  releaseWaitlistEntryAction, removeWaitlistEntryAction, requeueWaitlistEntryAction,
} from "@/app/(app)/settings/waitlist/actions";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const ENTRY = "33333333-3333-4333-8333-333333333333";
let reply: unknown = null;

function form() { const f = new FormData(); f.set("entry_id", ENTRY); return f; }

beforeEach(() => {
  notices.length = 0;
  vi.mocked(createAdminClient).mockReturnValue({
    rpc: () => Promise.resolve({ data: reply, error: null }),
  } as unknown as ReturnType<typeof createAdminClient>);
  vi.mocked(getCurrentPractitionerWithStudio).mockResolvedValue({
    practitioner: { role: "owner", user_id: "22222222-2222-4222-8222-222222222222" },
    studio: { id: STUDIO },
  } as never);
});

describe("withdrawn notice wiring", () => {
  it("a successful release asks once, for this studio and entry", async () => {
    reply = "released";
    await releaseWaitlistEntryAction(form());
    expect(notices).toEqual([{ studioId: STUDIO, entryId: ENTRY, action: "release" }]);
  });

  it("a successful remove asks once, before the redirect", async () => {
    reply = "removed";
    await expect(removeWaitlistEntryAction(form())).rejects.toThrow(/NEXT_REDIRECT/);
    expect(notices).toEqual([{ studioId: STUDIO, entryId: ENTRY, action: "remove" }]);
  });

  it("a refused release or remove asks nothing", async () => {
    for (const r of ["already_redeemed", "not_releasable", "not_owner"]) {
      reply = r;
      await releaseWaitlistEntryAction(form()).catch(() => {});
    }
    for (const r of ["not_found", "already_removed", "release_required", "not_removable"]) {
      reply = r;
      await removeWaitlistEntryAction(form()).catch(() => {});
    }
    expect(notices).toEqual([]);
  });

  it("claim, expire, requeue and close never ask", async () => {
    for (const [r, act] of [["claimed", claimWaitlistEntryAction], ["expired", expireWaitlistInvitationAction], ["requeued", requeueWaitlistEntryAction], ["closed", closeUnbookedWaitlistInvitationAction]] as const) {
      reply = r;
      await act(form()).catch(() => {});
    }
    expect(notices).toEqual([]);
  });
});
