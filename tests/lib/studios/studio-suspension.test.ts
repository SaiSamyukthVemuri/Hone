import { describe, expect, it } from "vitest";
import { studioIsSuspended } from "@/lib/studios/suspension";
import {
  clientManagePageAllowed,
  clientSelfServicePolicyFromStudio,
} from "@/lib/booking/client-self-service-policy";

// HON-83. A studio's suspension is one column on its row (0412). Until 0412 is
// applied the column is absent, and absent must mean "not suspended": nothing
// changes for any studio before the operator can suspend one.

describe("studioIsSuspended", () => {
  it("absent column (before 0412 applies), null and undefined rows mean NOT suspended", () => {
    expect(studioIsSuspended({ id: "s1" })).toBe(false);
    expect(studioIsSuspended({ id: "s1", suspended_at: null })).toBe(false);
    expect(studioIsSuspended(null)).toBe(false);
    expect(studioIsSuspended(undefined)).toBe(false);
  });

  it("a timestamp means suspended", () => {
    expect(studioIsSuspended({ suspended_at: "2026-12-05T10:00:00Z" })).toBe(true);
  });

  it("any other present value fails closed (suspended): a value we do not understand never grants access", () => {
    expect(studioIsSuspended({ suspended_at: "" })).toBe(true);
    expect(studioIsSuspended({ suspended_at: 0 })).toBe(true);
    expect(studioIsSuspended({ suspended_at: false })).toBe(true);
  });
});

describe("client self-service follows suspension", () => {
  it("a suspended studio offers no portal, no online cancellation and no online rescheduling, whatever its own flags say", () => {
    const policy = clientSelfServicePolicyFromStudio({
      client_cancellation_enabled: true,
      client_reschedule_enabled: true,
      client_portal_enabled: true,
      suspended_at: "2026-12-05T10:00:00Z",
    } as Parameters<typeof clientSelfServicePolicyFromStudio>[0]);
    expect(policy).toEqual({ cancellation: false, reschedule: false, portal: false });
    expect(clientManagePageAllowed(policy)).toBe(false);
  });

  it("restoring (suspended_at back to null) returns the studio's own saved preferences unchanged", () => {
    const saved = { client_cancellation_enabled: false, client_reschedule_enabled: true, client_portal_enabled: true };
    expect(
      clientSelfServicePolicyFromStudio({ ...saved, suspended_at: null } as Parameters<typeof clientSelfServicePolicyFromStudio>[0]),
    ).toEqual({ cancellation: false, reschedule: true, portal: true });
  });

  it("a row read before 0412 (no suspended_at key) keeps today's behaviour", () => {
    expect(clientSelfServicePolicyFromStudio({})).toEqual({ cancellation: true, reschedule: true, portal: true });
  });
});
