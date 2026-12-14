import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SenderRead, StudioSmsSenderState } from "@/lib/sms/sender-status";
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  connectSenderNumberAction: async () => ({ ok: true, message: null }),
  retrySavedSenderNumberAction: async () => ({ ok: true, message: null }),
  searchSenderNumbersAction: async () => ({ ok: true, message: null }),
  selectSenderNumberAction: async () => ({ ok: true, message: null }),
  sendTestNumberCodeAction: async () => ({ ok: true, message: null }),
  checkTestNumberCodeAction: async () => ({ ok: true, message: null }),
}));
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { SenderPicker } = await import("@/app/(app)/settings/integrations/text-messaging/SenderPicker");
const { pickerVisibility } = await import("@/lib/sms/sender-picker-copy");
const { readOwnSenderRecovery } = await import("@/lib/sms/sender-setup-recovery");
const html = (el: unknown) => renderToStaticMarkup(el as ReactNode);
const PRICING = { asOf: "2026-12-06", lines: [{ item: "Number", amount: "$1.15/month" }], note: "Carrier fees are extra.", payer: "the studio" };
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
  it("offers same-number recovery for a provisioning attempt the server found recoverable", () => {
    expect(pickerVisibility("working", "fake", true)).toBe("picker");
    expect(pickerVisibility("working", "fake", false)).toBe("in_progress");
  });
  it("retries a saved number without showing purchase or asking for its provider identifier", () => {
    const out = html(createElement(SenderPicker, {
      pricing: PRICING,
      identityPrefill: { displayName: null, helpContact: null },
      resume: { phoneNumber: "+12125550123", country: "US", areaCode: null, method: "saved" },
    }));
    expect(out).toContain("Retry this number");
    expect(out).toContain("+12125550123");
    expect(out).not.toContain("Choose a new number");
    expect(out).not.toContain('name="messagingServiceSid"');
  });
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
  it("offers purchase or connection for the same unfinished claim without restarting the number search", () => {
    const out = html(createElement(SenderPicker, { pricing: PRICING, identityPrefill: { displayName: null, helpContact: null }, resume: { phoneNumber: number, country: "US", areaCode: "212", method: "claimed" } }));
    expect(out).toContain(number);
    expect(out).toContain("Continue choosing this number");
    expect(out).toContain("Continue connecting this number");
    expect(out).not.toContain('data-picker-step="search"');
  });
  it("without one, the picker starts at the search as before", () => {
    const out = html(createElement(SenderPicker, { pricing: PRICING, identityPrefill: { displayName: null, helpContact: null }, resume: null }));
    expect(out).toContain('data-picker-step="search"');
    expect(out).not.toContain('name="phoneNumber" value=');
  });
  it("the setup page reads the held attempt and passes it to the picker", () => {
    const page = readFileSync("app/(app)/settings/integrations/text-messaging/page.tsx", "utf8");
    expect(page).toMatch(/readOwnSenderRecovery\(admin, smsRead, studio\.id, practitioner\.user_id\)/);
    expect(page).toMatch(/resume=\{recovery\?\.attempt \?\? null\}/);
  });
});
