import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { studioMaySetUpTexts, sharedSenderPermission, studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { honeRegistrationOpen } from "@/lib/sms/twilio-account";
import { ownNumberPath } from "@/lib/sms/own-number-countries";
import { planForNewNumber } from "@/lib/sms/number-plan";
import { createProvisioningStore } from "@/lib/sms/provisioning-store";
import { pickerRefusal } from "@/lib/sms/sender-picker";
import { textingReminderCountries } from "@/lib/sms/setup-availability";

vi.mock("server-only", () => ({}));
vi.unmock("@/lib/sms/studio-allowlist");

const invited = "12121212-1212-4212-8212-121212121212";
const other = "34343434-3434-4434-8434-343434343434";
const canada = "56565656-5656-4656-8656-565656565656";
const current = "2026-12-30T00:00:00Z";
const approved = { studioId: invited, studioCreatedAt: current };
const allowed = (id: string, created = current, role = "owner") => pickerRefusal({
  actor: { role, userId: "owner", studioId: id, studioName: "Example", studioCreatedAt: created },
  provider: {},
});
const account = { owner: "hone", accountSid: "AC" + "1".repeat(32) } as const;
const gate = (rpc: ReturnType<typeof vi.fn>, studioId = invited) =>
  createProvisioningStore({ rpc } as unknown as SupabaseClient, account).allowPurchase({ studioId, claimKey: "fixture", leaseGeneration: 1 });

describe("commercial account · one studio acquiring a first number", () => {
  beforeEach(() => {
    vi.stubEnv("TWILIO_HONE_REGISTRATION_ENABLED", "true");
    vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", undefined);
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", invited);
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", canada);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("an incomplete commercial account keeps registration shut and leaves the pilot restriction in place", () => {
    vi.stubEnv("TWILIO_HONE_ACCOUNT_SID", undefined);
    vi.stubEnv("TWILIO_HONE_AUTH_TOKEN", undefined);
    expect(honeRegistrationOpen()).toBe(false);
    expect(allowed(other)).toBe("studio_not_allowlisted");
    expect(sharedSenderPermission(canada)).toBe("allowed");
  });
  it("only the chosen studio can open setup, across the signup boundary", () => {
    for (const date of ["2026-12-22T23:59:59Z", "2026-12-23T00:00:00Z", current]) {
      expect(allowed(invited, date)).toBeNull();
      expect(allowed(other, date)).toBe("studio_not_allowlisted");
    }
    expect(allowed(canada)).toBe("studio_not_allowlisted");
  });
  it("uses the same designated, paying studio gate on the synthetic browser walk", async () => {
    vi.stubEnv("TWILIO_HONE_REGISTRATION_ENABLED", undefined);
    vi.stubEnv("HONE_SMS_PROVISIONING_FAKE", "allow");
    vi.stubEnv("VERCEL_ENV", undefined);
    const rpc = vi.fn(async () => ({ data: [], error: null }));
    expect(await planForNewNumber({ rpc } as unknown as SupabaseClient, invited)).toBe("no_plan");
    expect(rpc).toHaveBeenCalledExactlyOnceWith("hone_admin_subscriptions", { p_studio: invited });
    expect(allowed(other)).toBe("studio_not_allowlisted");
    expect(allowed(invited)).toBeNull();
    rpc.mockClear();
    await gate(rpc);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("allow_studio_number_purchase", {
      p_studio_id: invited, p_claim_key: "fixture", p_lease_generation: 1, p_needs_no_plan: false,
    });
    expect(sharedSenderPermission(canada)).toBe("allowed");
  });
  it("the studio's staff cannot act as the studio owner", () => {
    for (const role of ["front_desk", "practitioner", "receptionist"]) expect(allowed(invited, current, role)).toBe("not_owner");
  });
  it("keeps the existing Canadian list and the US country check separate", () => {
    expect(studioMaySendSms(canada)).toBe(true);
    expect(sharedSenderPermission(canada)).toBe("allowed");
    expect(sharedSenderPermission(invited)).toBe("not_listed");
    expect(ownNumberPath("CA")).toBeNull();
    expect(ownNumberPath(null)).toBeNull();
    expect(ownNumberPath("US")).toBe("toll_free");
  });
  it.each([undefined, "", ",", "x", invited + ",", invited + "," + other, invited + "," + invited, " " + invited])(
    "does not grant setup or a spend permission for an ambiguous list %s", async (list) => {
      vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", list);
      expect(studioMaySetUpTexts(approved)).toBe(false);
      const rpc = vi.fn(async () => ({ data: [{ answer: "allowed" }], error: null }));
      expect((await gate(rpc)).answer).not.toBe("allowed");
      expect(rpc).not.toHaveBeenCalled();
    },
  );
  it.each(["active", "past_due", "paused", "canceled", "missing", "unknown", "unreadable"])(
    "the invitation never waives a plan check for %s", async (status) => {
      const rpc = vi.fn(async () => ({
        data: status === "missing" ? [] : [{ studio_id: invited, status, cancel_at: null }],
        error: status === "unreadable" ? { code: "unavailable" } : null,
      }));
      const result = await planForNewNumber({ rpc } as unknown as SupabaseClient, invited);
      expect(rpc).toHaveBeenCalledExactlyOnceWith("hone_admin_subscriptions", { p_studio: invited });
      expect(result === "ok").toBe(status === "active");
    },
  );
  it("a different paid studio cannot claim the last slot", async () => {
    const rpc = vi.fn(async () => ({ data: [{ answer: "allowed" }], error: null }));
    expect((await gate(rpc, other)).answer).not.toBe("allowed");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("insists on the database rechecking payment at the spend boundary", async () => {
    const rpc = vi.fn(async () => ({ data: [{ answer: "no_plan" }], error: null }));
    expect((await gate(rpc)).answer).toBe("no_plan");
    expect(rpc).toHaveBeenCalledExactlyOnceWith("allow_studio_number_purchase", {
      p_studio_id: invited, p_claim_key: "fixture", p_lease_generation: 1, p_needs_no_plan: false,
    });
  });
  it("preserves an authorized claim and its lease", async () => {
    const rpc = vi.fn(async () => ({ data: [{ answer: "allowed" }], error: null }));
    expect((await gate(rpc)).answer).toBe("allowed");
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("does not invite a whole country to complete a restricted setup", () => {
    expect(textingReminderCountries()).toEqual([]);
  });
});
