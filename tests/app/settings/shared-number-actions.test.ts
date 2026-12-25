import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-allowlist");

const m = vi.hoisted(() => ({ current: vi.fn(), admin: vi.fn(), rpc: vi.fn(), limit: vi.fn(), alert: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: m.alert }));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: m.limit }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: m.current }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { m.admin(); return { rpc: m.rpc }; } }));
import { requestSharedNumberAction } from "@/app/(app)/settings/integrations/text-messaging/shared-number-actions";
import { SHARED_NUMBER_CONSENT_VERSION, SHARED_NUMBER_CONSENT_WORDING } from "@/lib/sms/shared-number-setup";

const STUDIO = { id: "11111111-1111-4111-8111-111111111111", created_at: "2026-12-22T23:59:59.999Z" };
const NEW = { ...STUDIO, created_at: "2026-12-23T00:00:00Z" };

const GOOD = { smsDisplayName: " Maple  Studio ", helpContact: "help@example.test", consentClientsOptIn: "yes", consentSharedNumber: "yes" };
const send = (over: Record<string, string | null> = {}) => {
  const form = new FormData();
  for (const [key, value] of Object.entries({ ...GOOD, ...over })) if (value !== null) form.set(key, value);
  return requestSharedNumberAction({ ok: false, message: null }, form);
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", STUDIO.id);
  vi.stubEnv("HONE_SMS_SHARED_NUMBER_REQUESTS_ENABLED", "true");
  vi.stubEnv("TWILIO_FROM_NUMBER", "+16045550199");
  m.current.mockResolvedValue({ practitioner: { role: "owner", user_id: "user-1" }, studio: STUDIO });
  m.limit.mockResolvedValue({ allowed: true });
  m.rpc.mockResolvedValue({ data: "requested", error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("asking for Hone's shared number", () => {
  it.each(["", "TRUE", undefined])("with its own switch at %j nobody may ask, and nothing is read or written", async (value) => {
    vi.stubEnv("HONE_SMS_SHARED_NUMBER_REQUESTS_ENABLED", value);
    expect(await send()).toEqual({ ok: false, message: "Text setup isn't open for your studio yet. Nothing was sent." });
    expect(m.admin).not.toHaveBeenCalled();
  });
  it("a new studio may ask by itself: nobody edits a list for it", async () => {
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", "");
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", "22222222-2222-4222-8222-222222222222");
    m.current.mockResolvedValue({ practitioner: { role: "owner", user_id: "user-1" }, studio: NEW });
    expect((await send()).ok).toBe(true);
    expect(m.rpc).toHaveBeenCalledOnce();
  });
  it("without the shared number itself nobody may ask", async () => {
    vi.stubEnv("TWILIO_FROM_NUMBER", "");
    expect(await send()).toEqual({ ok: false, message: "Text setup isn't open for your studio yet. Nothing was sent." });
    expect(m.admin).not.toHaveBeenCalled();
  });
  it("an older studio is refused before anything is read or written, unless Hone names it", async () => {
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", "");
    expect(await send()).toEqual({ ok: false, message: "Text setup isn't open for your studio yet. Nothing was sent." });
    expect(m.admin).not.toHaveBeenCalled();
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", STUDIO.id);
    expect((await send()).ok).toBe(true);
  });
  it("saves the chosen texts first, and asks for nothing when they could not be saved", async () => {
    const kinds = { textKindsShown: "yes", send_confirmation_sms: "yes" };
    m.rpc.mockResolvedValueOnce({ data: "saved", error: null });
    expect((await send(kinds)).ok).toBe(true);
    expect(m.rpc.mock.calls.map(([name]) => name)).toEqual(["choose_studio_texts", "request_studio_sms_shared_number"]);
    m.rpc.mockClear().mockResolvedValueOnce({ data: null, error: { code: "08006" } });
    expect(await send(kinds)).toEqual({ ok: false, message: "Your request could not be saved. Try again." });
    expect(m.rpc).toHaveBeenCalledOnce();
  });
  it("sends the session's studio and owner with the exact wording, and tells Hone", async () => {
    expect(await send()).toEqual({ ok: true, message: "Your request is with Hone. Texts start once Hone approves it." });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith("request_studio_sms_shared_number", {
      p_studio_id: STUDIO.id, p_owner_user_id: "user-1", p_consent_version: SHARED_NUMBER_CONSENT_VERSION,
      p_text_shared_number: SHARED_NUMBER_CONSENT_WORDING.sharedNumber, p_text_clients_opt_in: SHARED_NUMBER_CONSENT_WORDING.clientsOptIn,
      p_accepted_shared_number: true, p_accepted_clients_opt_in: true, p_sms_display_name: expect.stringMatching(/^Maple +Studio$/), p_help_contact: "help@example.test",
    });
    expect(m.alert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: "sms_shared_number_requested", safeDetails: { studio_id: STUDIO.id } }));
  });
  it.each([[{ role: "practitioner", user_id: "user-2" }], [{ role: "owner", user_id: null }]])("refuses %j before any service-role client exists", async (practitioner) => {
    m.current.mockResolvedValue({ practitioner, studio: STUDIO });
    expect((await send()).ok).toBe(false);
    expect(m.admin).not.toHaveBeenCalled();
  });
  it.each<[Record<string, string | null>, string]>([
    [{ smsDisplayName: "" }, "smsDisplayName"], [{ helpContact: "not a contact" }, "helpContact"],
    [{ consentClientsOptIn: null }, "consentClientsOptIn"], [{ consentSharedNumber: null }, "consentSharedNumber"],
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
