// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("@/app/cancel/[token]/actions", () => ({ publicCancelAppointmentAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { CancelledSuccess } = await import("@/app/cancel/[token]/CancelForm");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("moves a keyboard or screen reader user to the confirmation, not back to the top of the page", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () => root.render(createElement(CancelledSuccess, { waitlistBookingSlug: null, portalHref: null })));
  expect(document.activeElement?.textContent).toBe("Your appointment is cancelled.");
  await act(async () => root.unmount());
  container.remove();
});
