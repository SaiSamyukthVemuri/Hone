import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { readUsTextingEntitlement, type UsTextingStage } from "@/lib/sms/us-texting-entitlement";

vi.mock("server-only", () => ({}));

const studio = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const owner = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const client = (rpc: ReturnType<typeof vi.fn>) => ({ rpc }) as unknown as SupabaseClient;

describe("US studio funding is always a separate server read", () => {
  it.each(["setup", "purchase", "filing", "correction", "send", "status", "launch"] as const)("binds the signed actor to %s", async (stage) => {
    const rpc = vi.fn().mockResolvedValue({ data: "paid", error: null });
    const actor = stage === "send" || stage === "status" ? null : owner;
    expect(await readUsTextingEntitlement(client(rpc), studio, stage, actor)).toBe("paid");
    expect(rpc).toHaveBeenCalledExactlyOnceWith("us_texting_entitlement", {
      p_studio_id: studio, p_stage: stage, p_owner_user_id: actor,
    });
  });

  it("does not turn a missing or malformed response into a legacy exception", async () => {
    for (const data of [null, true, false, "allowed", "Paid", "legacy ", ["paid"], { decision: "sponsored" }]) {
      const rpc = vi.fn().mockResolvedValue({ data, error: null });
      expect(await readUsTextingEntitlement(client(rpc), studio, "purchase", owner)).toBe("unreadable");
    }
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: "legacy", error: { code: "PGRST202" } })
      .mockRejectedValueOnce(new Error("lost reply"))
      .mockResolvedValueOnce({ data: "legacy", error: null });
    const read = () => readUsTextingEntitlement(client(rpc), studio, "setup", owner);
    expect(await read()).toBe("unreadable");
    expect(await read()).toBe("unreadable");
    expect(await read()).toBe("legacy");
  });

  it("never caches a sponsorship between approval, retry and revocation", async () => {
    const rpc = vi.fn();
    for (const data of ["sponsored", "sponsor_revoked", "sponsor_expired", "paused", "out_of_scope",
      "not_owner", "not_us", "account_stopped", "billing_review", "no_plan", "unreadable"]) {
      rpc.mockResolvedValueOnce({ data, error: null });
      expect(await readUsTextingEntitlement(client(rpc), studio, "purchase", owner)).toBe(data);
    }
    expect(rpc).toHaveBeenCalledTimes(11);
  });

  it("refuses ambiguous stages and absent or inappropriate actors before any RPC", async () => {
    const rpc = vi.fn();
    const admin = client(rpc);
    expect(await readUsTextingEntitlement(admin, "", "purchase", owner)).toBe("unreadable");
    expect(await readUsTextingEntitlement(admin, studio, "other" as UsTextingStage, owner)).toBe("unreadable");
    expect(await readUsTextingEntitlement(admin, studio, "filing", null)).toBe("not_owner");
    expect(await readUsTextingEntitlement(admin, studio, "send", owner)).toBe("not_owner");
    expect(await readUsTextingEntitlement(admin, studio, "setup", "not-an-owner")).toBe("not_owner");
    expect(rpc).not.toHaveBeenCalled();
  });
});
