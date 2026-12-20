// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  refreshCustomerProfileAction: vi.fn(),
  startCustomerProfileAction: vi.fn(),
}));

const { BusinessProfile } = await import("@/app/(app)/settings/integrations/text-messaging/BusinessProfile");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(documentPath: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ name: `https://hone.test${documentPath}` } as PerformanceEntry]);
  const el = document.createElement("div");
  const root = createRoot(el);
  await act(async () => root.render(createElement(BusinessProfile, { statusLine: "Not started", canSubmit: true })));
  return { el, root };
}

it("review P2: reached by client-side navigation, the profile form opens only through a full load of the setup page", async () => {
  const { el, root } = await render("/calendar");
  expect([...el.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Open the business profile form");
  const link = el.querySelector<HTMLAnchorElement>('a[href="/settings/integrations/text-messaging"]');
  expect(link?.textContent).toBe("Open the secure verification page");
  await act(async () => root.unmount());
});

it("control: on a full load of the setup page the profile form button is offered", async () => {
  const { el, root } = await render("/settings/integrations/text-messaging");
  expect([...el.querySelectorAll("button")].map((b) => b.textContent)).toContain("Open the business profile form");
  await act(async () => root.unmount());
});
