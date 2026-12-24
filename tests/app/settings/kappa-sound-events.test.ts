import { afterEach, beforeEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ role: "owner", record: vi.fn(async () => {}) }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ studio: { id: "s" }, practitioner: { id: "p", role: h.role } }) }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotificationAndWait: h.record }));
import { sendTestNotificationAction } from "@/app/(app)/settings/sounds/kappa-event-actions";

beforeEach(() => { h.role = "owner"; h.record.mockClear(); });
afterEach(() => vi.unstubAllEnvs());

it("refuses everywhere except synthetic Kappa, production included", async () => {
  for (const flag of ["", "false", "1"]) {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", flag);
    expect(await sendTestNotificationAction("new_booking")).toEqual({ ok: false });
  }
  expect(h.record).not.toHaveBeenCalled();
});

it("on Kappa it reaches only the owner who pressed it, with no client, visit or link", async () => {
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
  expect(await sendTestNotificationAction("new_booking")).toEqual({ ok: true });
  expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ studioId: "s", practitionerId: "p", eventType: "new_booking", appointmentId: null, clientId: null, href: null }));
  h.record.mockClear();
  expect(await sendTestNotificationAction("toString")).toEqual({ ok: false });
  h.role = "practitioner";
  expect(await sendTestNotificationAction("new_booking")).toEqual({ ok: false });
  expect(h.record).not.toHaveBeenCalled();
});
