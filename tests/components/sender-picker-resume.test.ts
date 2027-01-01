import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SenderRead, StudioSmsSenderState } from "@/lib/sms/sender-status";
const { readOwnSenderRecovery } = await import("@/lib/sms/sender-setup-recovery");
const number = "+12125550123";
const sid = `MG${"a".repeat(32)}`;
const row = (over: Partial<StudioSmsSenderState> = {}): SenderRead => ({
  ok: true as const,
  sender: {
    id: "s1",
    studio_id: "st1",
    provider: "twilio",
    status: "error",
    country: "US",
    requested_area_code: "212",
    phone_number: number,
    provisioned_at: null,
    last_test_ok_at: null,
    last_error_code: "provider_timeout",
    last_error_at: "2026-12-10T00:00:00Z",
    released_at: null,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    ...over,
  },
});
const registered = (over: Record<string, unknown> = {}) => ({
  data: { senders: [{ id: "s1", studio_id: "st1", phone_number: number, status: "error", messaging_service_sid: sid, ...over }] },
  error: null,
});
const readRecovery = (read: SenderRead, rpc: ReturnType<typeof vi.fn>, now?: number) =>
  readOwnSenderRecovery({ rpc } as unknown as SupabaseClient, read, "st1", "owner", now);

describe("a reload resumes a setup whose number was bought but did not finish", () => {
  it("an unfinished setup holding a number is resumable with that number and the server's service identifier", async () => {
    const rpc = vi.fn().mockResolvedValue(registered());
    expect(await readRecovery(row(), rpc)).toEqual({
      attempt: { phoneNumber: number, country: "US", areaCode: "212", method: "saved" },
      messagingServiceSid: sid,
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("get_live_studio_sms_sender_registration_state", { p_studio_id: "st1" });
  });
  it("nothing to resume without a held claim, for other statuses, or when the read failed", async () => {
    expect(await readRecovery(row({ phone_number: null }), vi.fn().mockResolvedValue({ data: [], error: null }))).toBeNull();
    const rpc = vi.fn();
    for (const status of ["off", "active", "released", "suspended"] as const) expect(await readRecovery(row({ status }), rpc)).toBeNull();
    expect(await readRecovery(row({ last_error_code: "number_no_longer_available" }), rpc)).toBeNull();
    expect(await readRecovery(row({ studio_id: "st2" }), rpc)).toBeNull();
    expect(await readRecovery({ ok: true, sender: null }, rpc)).toBeNull();
    expect(await readRecovery({ ok: false }, rpc)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });
  it("fails closed if the registration read is missing or disagrees about sender, tenant, status, number or service", async () => {
    for (const over of [{ id: "s2" }, { studio_id: "st2" }, { status: "active" }, { phone_number: "+12125550124" }, { messaging_service_sid: "bad" }]) {
      expect(await readRecovery(row(), vi.fn().mockResolvedValue(registered(over)))).toBeNull();
    }
    expect(await readRecovery(row(), vi.fn().mockResolvedValue({ data: null, error: { code: "read_failed" } }))).toBeNull();
  });
  it("after expiry reads the original number, even if the worker never saved provider identifiers", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ result: "not_releasable", sender_id: "s1", claimed_phone_number: number }], error: null });
    const read = row({ status: "provisioning", phone_number: null });
    const claimAt = Date.parse("2026-12-10T00:00:00Z");
    expect(await readRecovery(read, rpc, claimAt + 299_999)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    expect(await readRecovery(read, rpc, claimAt + 300_000)).toEqual({
      attempt: { phoneNumber: number, country: "US", areaCode: "212", method: "claimed" },
      messagingServiceSid: null,
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("get_releasable_studio_sms_claim", { p_studio_id: "st1", p_actor_user_id: "owner" });
  });
  it("the setup page reads the held attempt, and resumes it only when setup can be finished", () => {
    const page = readFileSync("app/(app)/settings/integrations/text-messaging/page.tsx", "utf8");
    expect(page).toMatch(/readOwnSenderRecovery\(admin, smsRead, studio\.id, practitioner\.user_id\)/);
    expect(page).toMatch(/const us = ownNumberPath\(facts\.country\) !== null\s+\? await readUsTextingEntitlement\(admin, studio\.id, entitlementStage\(facts\), practitioner\.user_id\) : null;/);
    const funding = readFileSync("lib/sms/us-sms-pilot.ts", "utf8");
    expect(page).toContain('const pilot = facts.country === "US" ? await readUsSmsPilot(admin, studio.id, practitioner.user_id) : "unavailable";');
    expect(page).toContain('const receipt = typeof pilot === "object" ? pilot.receipt : null;');
    expect(page).toContain('const limited = us === "sponsored" && receipt?.state === "accepted" ? receipt : null;');
    expect(page).toContain("const ordinary = ordinaryUsTextFunding(us, pilot);");
    expect(funding).toContain('if (access !== "paid" && access !== "sponsored") return false;');
    expect(funding).toContain('if (typeof pilot === "string") return pilot === "unavailable";');
    expect(funding).toContain("US_SMS_PILOT.kinds.every(([key]) => choices[key] === false)");
    expect(page).toContain("const funded = ordinary || limited !== null;");
    expect(page).toContain('const texts = ordinary || pilot === "unavailable" ? openTexts?.choice ?? null : null;');
    expect(page).toContain('const ownNumberOpen = us === "legacy" ? ownNumberSetupOpen(setupStudio) : funded && ownNumberServiceOpen();');
    expect(page.indexOf("const us = ownNumberPath")).toBeLessThan(page.indexOf("const ownNumberOpen ="));
    expect(page.indexOf("const ownNumberOpen =")).toBeLessThan(page.indexOf("const resumable ="));
    expect(page).toContain('if (view.kind !== "setup" || view.step !== 1 || us !== "legacy") return view;');
    expect(page).toContain("const plan = await planForNewNumber(admin, studio.id);");
    expect(page).toContain('if (plan === "unreadable") return { kind: "stopped", reason: "unreadable", phone: null };');
    expect(page).toContain("const resumable = recovery !== null && ownNumberOpen;");
    expect(page).toContain("resume: resumable ? recovery.attempt : null,");
  });
});
