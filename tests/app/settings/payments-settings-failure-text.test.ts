// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const S = vi.hoisted(() => ({
  connect: vi.fn<() => Promise<{ ok: false; error: string }>>(),
  dashboard: vi.fn<() => Promise<{ ok: false; error: string }>>(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/settings/payments/actions", () => ({
  startStripeConnectOnboardingAction: () => S.connect(),
  openStripeDashboardAction: () => S.dashboard(),
  refreshStripeStatusAction: async () => ({ ok: true }),
}));
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PaymentsSettings, ONBOARDING_FAILURE, DASHBOARD_FAILURE } = await import("@/app/(app)/settings/payments/PaymentsSettings");
const { LOST_REQUEST_FAILURE } = await import("@/lib/actions/action-result");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const LEAKY = "Stripe said: acct_1XYZ secret_detail 42501";
const mounts: HTMLElement[] = [];
function mount(view: "setup" | "card-on-file" = "setup", paidServiceCount: number | null = 0) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mounts.push(host);
  act(() =>
    createRoot(host).render(
      createElement(PaymentsSettings, {
        status: { accountStatus: "restricted", chargesEnabled: true, payoutsEnabled: true, onboardingCompletedAt: null, livemode: false },
        runtimeMode: "test",
        banner: { tone: "info", headline: "h", detail: "d" },
        portalCardMessage: "p",
        bookingCardMessage: "b",
        paidServiceCount,
        hasCancellationPolicy: false,
        hasNoShowPolicy: false,
        view,
      }),
    ),
  );
  return host;
}
const button = (host: HTMLElement, label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
const press = async (b: HTMLButtonElement) => {
  await act(async () => {
    b.click();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
};
beforeEach(() => { S.connect.mockReset(); S.dashboard.mockReset(); });
afterEach(() => { mounts.splice(0).forEach((m) => m.remove()); });
describe("PaymentsSettings shows a fixed sentence for a thrown action error", () => {
  it("onboarding: the thrown text is never rendered", async () => {
    S.connect.mockRejectedValue(new Error(LEAKY));
    const host = mount();
    await press(button(host, "Continue Stripe setup"));
    expect(host.textContent).toContain(ONBOARDING_FAILURE);
    expect(host.textContent).not.toMatch(/acct_1XYZ|secret_detail|42501|Stripe said/);
  });
  it("dashboard: the thrown text is never rendered", async () => {
    S.dashboard.mockRejectedValue(new Error(LEAKY));
    const host = mount();
    await press(button(host, "Open Stripe dashboard"));
    expect(host.textContent).toContain(DASHBOARD_FAILURE);
    expect(host.textContent).not.toMatch(/acct_1XYZ|secret_detail|42501|Stripe said/);
  });
  it.each([["Continue Stripe setup", "connect"], ["Open Stripe dashboard", "dashboard"]] as const)("%s: a refusal the server explains is shown as written", async (label, action) => {
    const error = "Your studio's payment country is not set yet. Contact Hone support to set it.";
    S[action].mockResolvedValue({ ok: false, error });
    const host = mount();
    await press(button(host, label));
    expect(host.textContent).toContain(error);
    expect(host.textContent).not.toMatch(/Check your connection/);
  });
  it("a lost request gets the connection sentence, still without the thrown text", async () => {
    S.connect.mockRejectedValue(new TypeError("Failed to fetch"));
    const host = mount();
    await press(button(host, "Continue Stripe setup"));
    expect(host.textContent).toContain(LOST_REQUEST_FAILURE);
  });
  it("a Next redirect signal is not shown as an error (it must propagate)", async () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/x;307;" });
    S.connect.mockRejectedValue(redirect);
    const host = mount();
    const seen: unknown[] = [];
    const onErr = (e: ErrorEvent) => { seen.push(e.error); e.preventDefault(); };
    window.addEventListener("error", onErr);
    try { await press(button(host, "Continue Stripe setup")); } catch (e) { seen.push(e); }
    window.removeEventListener("error", onErr);
    expect(host.textContent).not.toContain(ONBOARDING_FAILURE);
    expect(seen).toContain(redirect);
  });
});

it("distinguishes a failed service count from a confirmed empty list", () => {
  expect(mount("card-on-file", null).textContent).toContain("Could not check paid services");
  expect(mount("card-on-file", 0).textContent).toContain("No paid services configured yet");
});
