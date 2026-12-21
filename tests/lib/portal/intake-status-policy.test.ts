import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { openIntakeForInlineView } from "@/lib/intake/queries";
import { getPortalIntakeStatus } from "@/lib/portal/queries";
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/intake/queries", () => ({ openIntakeForInlineView: vi.fn(async () => ({ id: "intake", url: "https://app.test/intake/t" })) }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.test" }));

function database(intake: Record<string, unknown> | null, policy: string) {
  vi.mocked(createAdminClient).mockReturnValue(createClient("http://test.invalid", "fixture", {
    global: {
      fetch: async (request) => {
        const table = new URL(String(request)).pathname.split("/").pop();
        if (table === "studios") return Response.json([{ booking_intake_policy: policy }]);
        return Response.json(intake ? [intake] : []);
      },
    },
  }));
}
afterEach(() => vi.clearAllMocks());

describe("portal intake status honours the studio's intake policy", () => {
  it("creates and requests nothing on sign-in when the studio does not ask online", async () => {
    database(null, "not_requested");
    expect(await getPortalIntakeStatus("studio", "client")).toEqual({ kind: "not_requested" });
    database({ id: "old", status: "draft", requested_at: null }, "not_requested");
    expect(await getPortalIntakeStatus("studio", "client")).toEqual({ kind: "not_requested" });
    expect(openIntakeForInlineView).not.toHaveBeenCalled();
  });

  it("still shows an intake staff requested, and a submitted one as complete", async () => {
    database({ id: "staff", status: "draft", requested_at: "2026-12-15T10:00:00Z" }, "not_requested");
    expect(await getPortalIntakeStatus("studio", "client")).toEqual({ kind: "outstanding", url: "https://app.test/intake/t" });
    database({ id: "done", status: "submitted", requested_at: null }, "not_requested");
    expect(await getPortalIntakeStatus("studio", "client")).toEqual({ kind: "complete" });
  });

  it.each(["before_confirmation", "after_booking"])("keeps asking on sign-in under %s", async (policy) => {
    database(null, policy);
    expect(await getPortalIntakeStatus("studio", "client")).toEqual({ kind: "outstanding", url: "https://app.test/intake/t" });
    expect(openIntakeForInlineView).toHaveBeenCalledTimes(1);
  });
});
