import { describe, expect, it, vi } from "vitest";
import { readSimulatedRegistration } from "@/lib/sms/kappa-carrier-review";

vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: vi.fn() }));
const PHONE = "+14165550142";
const admin = (campaign_status: string | null, error: unknown = null) => ({
  rpc: async () => ({
    error,
    data: {
      senders: [{ id: "sender-1", status: "active", phone_number: PHONE }],
      campaign_bindings: campaign_status ? [{ sender_id: "sender-1", phone_number: PHONE, campaign_status }] : [],
    },
  }),
}) as never;

describe("a Canadian registration survives a reload", () => {
  it.each([[null, "Draft"], ["none", "Draft"], ["pending", "Pending"], ["failed", "Needs changes"], ["verified", "Approved"]])("recorded %s reads as %s", async (status, shown) => {
    expect(await readSimulatedRegistration(admin(status), "studio-1", PHONE)).toBe(shown);
  });
  it("an unreadable record claims nothing", async () => {
    expect(await readSimulatedRegistration(admin("failed", { code: "x" }), "studio-1", PHONE)).toBeNull();
  });
});
