import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  connectSenderNumberAction: async () => ({ ok: true, message: null }),
  searchSenderNumbersAction: async () => ({ ok: true, message: null }),
  selectSenderNumberAction: async () => ({ ok: true, message: null }),
  sendTestNumberCodeAction: async () => ({ ok: true, message: null }),
  checkTestNumberCodeAction: async () => ({ ok: true, message: null }),
}));
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { SenderPicker } = await import("@/app/(app)/settings/integrations/text-messaging/SenderPicker");
const { resumableAttempt } = await import("@/lib/sms/sender-picker-copy");
const html = (el: unknown) => renderToStaticMarkup(el as ReactNode);
const PRICING = { asOf: "2026-12-06", lines: [{ item: "Number", amount: "$1.15/month" }], note: "Carrier fees are extra.", payer: "the studio" };
const row = (over: Record<string, unknown>) => ({
  ok: true as const,
  sender: {
    id: "s1",
    studio_id: "st1",
    provider: "twilio",
    status: "error",
    country: "US",
    requested_area_code: "212",
    phone_number: "+12125550123",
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
describe("a reload resumes a setup whose number was bought but did not finish", () => {
  it("an unfinished setup holding a number is resumable with that number, country and area code", () => {
    expect(resumableAttempt(row({}) as never)).toEqual({ phoneNumber: "+12125550123", country: "US", areaCode: "212" });
  });
  it("nothing to resume without a held number, for other statuses, or when the read failed", () => {
    expect(resumableAttempt(row({ phone_number: null }) as never)).toBeNull();
    for (const status of ["off", "active", "released", "suspended"]) expect(resumableAttempt(row({ status }) as never)).toBeNull();
    expect(resumableAttempt({ ok: true, sender: null } as never)).toBeNull();
    expect(resumableAttempt({ ok: false } as never)).toBeNull();
  });
  it("the picker opens on the held number's confirm step, so the retry sends that same number", () => {
    const out = html(createElement(SenderPicker, { pricing: PRICING, identityPrefill: { displayName: null, helpContact: null }, resume: { phoneNumber: "+12125550123", country: "US", areaCode: "212" } }));
    expect(out).toContain('name="phoneNumber" value="+12125550123"');
    expect(out).toContain('name="country" value="US"');
    expect(out).toMatch(/did not finish/);
    expect(out).not.toContain('data-picker-step="search"');
  });
  it("without one, the picker starts at the search as before", () => {
    const out = html(createElement(SenderPicker, { pricing: PRICING, identityPrefill: { displayName: null, helpContact: null }, resume: null }));
    expect(out).toContain('data-picker-step="search"');
    expect(out).not.toContain('name="phoneNumber" value=');
  });
  it("the setup page reads the held attempt and passes it to the picker", () => {
    const page = readFileSync("app/(app)/settings/integrations/text-messaging/page.tsx", "utf8");
    expect(page).toMatch(/resume=\{resumableAttempt\(smsRead\)\}/);
  });
});
