import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ current: vi.fn(), admin: vi.fn(), rpc: vi.fn(), limit: vi.fn(), alert: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: m.alert }));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: m.limit }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: m.current }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { m.admin(); return { rpc: m.rpc }; } }));
import { requestSharedNumberAction } from "@/app/(app)/settings/integrations/text-messaging/shared-number-actions";
import { SHARED_NUMBER_CONSENT_VERSION, SHARED_NUMBER_CONSENT_WORDING } from "@/lib/sms/shared-number-setup";

const GOOD = { smsDisplayName: " Maple  Studio ", helpContact: "help@example.test", confirmIdentity: "yes", consentClientsOptIn: "yes", consentSharedNumber: "yes" };
const send = (over: Record<string, string | null> = {}) => {
  const form = new FormData();
  for (const [key, value] of Object.entries({ ...GOOD, ...over })) if (value !== null) form.set(key, value);
  return requestSharedNumberAction({ ok: false, message: null }, form);
};
beforeEach(() => {
  vi.clearAllMocks();
  m.current.mockResolvedValue({ practitioner: { role: "owner", user_id: "user-1" }, studio: { id: "studio-1" } });
  m.limit.mockResolvedValue({ allowed: true });
  m.rpc.mockResolvedValue({ data: "requested", error: null });
});

describe("asking for Hone's shared number", () => {
  it("sends the session's studio and owner with the exact wording, and tells Hone", async () => {
    expect(await send()).toEqual({ ok: true, message: "Your request is with Hone. Texts start once Hone approves it." });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith("request_studio_sms_shared_number", {
      p_studio_id: "studio-1", p_owner_user_id: "user-1", p_consent_version: SHARED_NUMBER_CONSENT_VERSION,
      p_text_shared_number: SHARED_NUMBER_CONSENT_WORDING.sharedNumber, p_text_clients_opt_in: SHARED_NUMBER_CONSENT_WORDING.clientsOptIn,
      p_accepted_shared_number: true, p_accepted_clients_opt_in: true, p_sms_display_name: expect.stringMatching(/^Maple +Studio$/), p_help_contact: "help@example.test",
    });
    expect(m.alert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: "sms_shared_number_requested", safeDetails: { studio_id: "studio-1" } }));
  });
  it.each([[{ role: "practitioner", user_id: "user-2" }], [{ role: "owner", user_id: null }]])("refuses %j before any service-role client exists", async (practitioner) => {
    m.current.mockResolvedValue({ practitioner, studio: { id: "studio-1" } });
    expect((await send()).ok).toBe(false);
    expect(m.admin).not.toHaveBeenCalled();
  });
  it.each<[Record<string, string | null>, string]>([
    [{ smsDisplayName: "" }, "smsDisplayName"], [{ helpContact: "not a contact" }, "helpContact"],
    [{ confirmIdentity: null }, "consent"], [{ consentClientsOptIn: null }, "consent"], [{ consentSharedNumber: null }, "consent"],
  ])("names the field to fix for %j and sends nothing", async (over, field) => {
    const out = await send(over);
    expect(out.ok).toBe(false);
    expect(Object.keys(out.fieldErrors ?? {})).toEqual([field]);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it.each([["already_requested", true], ["already_approved", true], ["not_owner", false], ["not_canadian", false], ["has_own_number", false], ["not_accepted", false], ["invalid_input", false], ["surprise", false]])(
    "%s has its own answer and alerts nobody", async (data, ok) => {
      m.rpc.mockResolvedValue({ data, error: null });
      const out = await send();
      expect(out.ok).toBe(ok);
      expect(out.message).toBeTruthy();
      expect(m.alert).not.toHaveBeenCalled();
    });
  it("says it is not available before the migration, and stops at the rate limit", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function public.request_studio_sms_shared_number(p_x) in the schema cache", hint: null } });
    expect((await send()).message).toBe("The shared number is not available to request yet. Nothing was sent.");
    m.limit.mockResolvedValue({ allowed: false });
    m.rpc.mockClear();
    expect((await send()).ok).toBe(false);
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
