// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSetupGuide, type SetupGuideFacts } from "@/lib/onboarding/setup-guide";

const h = vi.hoisted(() => ({ path: "/settings/services", query: "", sent: [] as Array<Record<string, string>>, answer: null as { message: string } | null, fail: null as Error | null, finished: 0 }));
vi.mock("@/app/(app)/getting-started/actions", () => ({
  continueSetupAction: async (_p: unknown, form: FormData) => {
    h.sent.push(Object.fromEntries(form.entries()) as Record<string, string>);
    if (h.fail) throw h.fail;
    return h.answer;
  },
  finishSetupAction: async () => { h.finished += 1; return null; },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => h.path,
  useSearchParams: () => new URLSearchParams(h.query),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return { default: ({ href, children, ...rest }: Record<string, unknown>) => createElement("a", { href, ...rest }, children as never), useLinkStatus: () => ({ pending: false }) };
});

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SetupReturnBar } = await import("@/components/onboarding/setup-return-bar");
const { SetupGuideCard, SetupGuidePanel } = await import("@/components/onboarding/setup-guide");
const { UnsavedChangesProvider, useUnsavedChangesGuard } = await import("@/components/settings/unsaved-changes");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const show = (node: unknown) => act(async () => root.render(node as never));
const press = (name: string) => act(async () => {
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!button) throw new Error(`no button ${name}`);
  button.click();
});
const status = () => host.querySelector('[role="status"]:not(.sr-only)')?.textContent;

beforeEach(() => {
  Object.assign(h, { path: "/settings/services", query: "", sent: [], answer: null, fail: null, finished: 0 });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const facts = (over: Partial<SetupGuideFacts> = {}): SetupGuideFacts => ({
  readiness: { status: "ready" }, activeServices: 1, hasOpenDay: null,
  studio: { send_confirmation_emails: true, postcare_aftercare_text: "a", cancellation_policy_text: "b", no_show_policy_text: "c" },
  payments: "ready", paymentsSkipped: false, card: "not_required", appointments: 1, bookingPageHref: "/book/example", ...over,
});

function Dirty() {
  useUnsavedChangesGuard("test", true);
  return null;
}

describe("the bar on a settings page", () => {
  it("shows only when the owner came from the setup guide", async () => {
    await show(createElement(SetupReturnBar));
    expect(host.innerHTML).toBe("");
    h.query = "setup=<b>x</b>";
    await show(createElement(SetupReturnBar, { key: 2 }));
    expect(host.innerHTML).toBe("");
  });

  it("sends the step and page, and shows the reason when the step is not finished", async () => {
    h.query = "setup=services";
    h.answer = { message: "Not finished yet. Add a service." };
    await show(createElement(SetupReturnBar));
    expect(host.textContent).toContain("Studio setup: Services.");
    await press("Next step");
    expect(h.sent).toEqual([{ from: "services", path: "/settings/services" }]);
    expect(status()).toBe("Not finished yet. Add a service.");
  });

  it("does not leave while there are unsaved changes", async () => {
    h.query = "setup=hours";
    await show(createElement(UnsavedChangesProvider, null, createElement(SetupReturnBar), createElement(Dirty)));
    await press("Next step");
    expect(h.sent).toEqual([]);
    expect(status()).toBe("You have unsaved changes. Save them first.");
  });

  it("a lost connection is explained and can be tried again", async () => {
    h.query = "setup=services";
    h.fail = new TypeError("Failed to fetch");
    await show(createElement(SetupReturnBar));
    await press("Next step");
    expect(status()).toMatch(/Could not reach Hone/);
    h.fail = null;
    await press("Next step");
    expect(h.sent).toHaveLength(2);
  });
});

describe("the guide", () => {
  it("names one next step, and optional payments can be left for later", async () => {
    await show(createElement(SetupGuideCard, { guide: buildSetupGuide(facts({ payments: "not_connected", appointments: 0 })) }));
    expect(host.textContent).toContain("Next: Payments (optional)");
    expect(host.querySelector('a[href="/book/example"]')?.textContent).toContain("Do this later, go to First test booking");
    expect(host.textContent).toContain("5 of 7 steps complete");
    expect(host.querySelectorAll("button")).toHaveLength(1);
    await press("Connect payments");
    expect(h.sent).toEqual([{}]);
  });

  it("the test booking opens in a new tab and says so", async () => {
    await show(createElement(SetupGuidePanel, { guide: buildSetupGuide(facts({ appointments: 0 })) }));
    const links = [...host.querySelectorAll<HTMLAnchorElement>('a[href="/book/example"]')];
    expect(links).toHaveLength(2);
    for (const a of links) expect([a.target, a.rel]).toEqual(["_blank", "noopener"]);
    expect(links[0].textContent).toContain("opens a new tab");
    expect(links[1].getAttribute("aria-label")).toBe("Open First test booking (opens a new tab)");
    expect(host.querySelector('[aria-current="step"]')?.getAttribute("data-step")).toBe("test_booking");
  });

  it("every Open link in the list is at least 44 px wide and tall", async () => {
    await show(createElement(SetupGuidePanel, { guide: buildSetupGuide(facts({ appointments: 0 })) }));
    const rows = [...host.querySelectorAll("li a")];
    expect(rows).toHaveLength(7);
    for (const a of rows) expect(a.className.split(" ")).toEqual(expect.arrayContaining(["min-h-11", "min-w-11"]));
  });

  it("names and links the step that holds setup up, and never says there is nothing to do", async () => {
    await show(createElement(SetupGuidePanel, { guide: buildSetupGuide(facts({ card: "unavailable", payments: "charges_disabled", appointments: 0 })) }));
    const held = host.querySelector('[data-testid="setup-held-up"]')!;
    expect(held.textContent).toContain("Payments is holding up your setup.");
    expect(held.textContent).toContain("Stripe has not approved this account.");
    expect(held.querySelector("a")?.getAttribute("href")).toBe("/settings/payments/setup?setup=payments");
    expect(host.textContent).not.toContain("Nothing for you to do");
  });

  it("a finished studio is offered the dashboard and no next step", async () => {
    await show(createElement(SetupGuidePanel, { guide: buildSetupGuide(facts()) }));
    expect(host.textContent).toContain("Your studio is set up");
    expect(host.textContent).not.toContain("Next:");
    await press("Go to dashboard");
    expect(h.finished).toBe(1);
  });

  it("a check that failed is said in words, not shown as to do", async () => {
    await show(createElement(SetupGuidePanel, { guide: buildSetupGuide(facts({ readiness: null, activeServices: null, appointments: null })) }));
    expect(host.textContent).toContain("Some steps could not be checked. Reload the page to try again.");
    expect(host.querySelector('[data-step="hours"]')?.textContent).toContain("Could not check");
  });
});
