// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildContentSecurityPolicy } from "@/lib/security/headers";

const calls = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  startTollFreeVerificationAction: calls.start,
  refreshTollFreeVerificationAction: vi.fn(),
  startCustomerProfileAction: vi.fn(),
  refreshCustomerProfileAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
import { TollFreeVerification } from "@/app/(app)/settings/integrations/text-messaging/TollFreeVerification";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { startTollFreeVerification } from "@/lib/sms/toll-free-verification";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
const button = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Open the approval form")!;

describe("opening the carrier's approval form", () => {
  it("a sole proprietor's request loads the real form for that request, from a host the page's policy allows", async () => {
    const provider = new FakeSmsProvisioningProvider();
    calls.start.mockImplementation((businessType: string) =>
      startTollFreeVerification({
        actor: { role: "owner", studioId: "studio" },
        sender: { status: "awaiting_verification", phone_number: "+18445550123" },
        starter: provider,
        env: { TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL: "verification@example.test" },
        businessType,
      }),
    );
    await act(async () => root.render(createElement(TollFreeVerification, { business: null, simulated: false })));
    expect(button().disabled).toBe(true);
    await act(async () => host.querySelector<HTMLInputElement>('input[value="sole_proprietor"]')!.click());
    expect(button().disabled).toBe(false);
    await act(async () => button().click());
    await vi.waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());

    expect(calls.start).toHaveBeenCalledWith("sole_proprietor");
    const url = new URL(document.querySelector("iframe")!.src);
    expect(url.hostname).toBe("inquiry.withpersona.com");
    expect(url.href).toMatch(/inq_fake[0-9a-f]+/);
    expect(buildContentSecurityPolicy({ env: "production", supabaseUrl: null })).toMatch(/frame-src [^;]*https:\/\/\*\.withpersona\.com/);
  });
});
