import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ portal: vi.fn(), capability: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: m.portal }));
vi.mock("@/lib/booking/first-visit-capability", () => ({ getFirstVisitCapability: m.capability }));
import { requireBookingAccessForAction } from "@/lib/booking/booking-access";

const expired = { ok: false, code: "session_expired", error: "Expired" };
beforeEach(() => vi.clearAllMocks());

describe("booking access", () => {
  it("uses the full portal session first and never reads the booking cookie then", async () => {
    m.portal.mockResolvedValue({ ok: true, session: { studioId: "s", clientId: "c" } });
    expect(await requireBookingAccessForAction("Expired")).toEqual({ ok: true, session: { kind: "portal", studioId: "s", clientId: "c", holdId: null } });
    expect(m.capability).not.toHaveBeenCalled();
  });
  it("falls back to a first-visit capability bound to its own hold", async () => {
    m.portal.mockResolvedValue(expired);
    m.capability.mockResolvedValue({ studioId: "s", clientId: "n", holdId: "h", sessionId: "x", expiresAt: "" });
    expect(await requireBookingAccessForAction("Expired")).toEqual({ ok: true, session: { kind: "first_visit", studioId: "s", clientId: "n", holdId: "h" } });
  });
  it("returns the portal refusal when neither exists", async () => {
    m.portal.mockResolvedValue(expired);
    m.capability.mockResolvedValue(null);
    expect(await requireBookingAccessForAction("Expired")).toEqual(expired);
  });
});
