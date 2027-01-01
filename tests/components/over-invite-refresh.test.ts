// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { OverInviteBatches } from "@/components/waitlist/over-invite-batches";
import { tallyItems } from "@/lib/waitlist/over-invite-progress";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

it("says waiting invitations were not sent, and Refresh status only reads again", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  const root = createRoot(node);
  const action = vi.fn();
  const batch = { id: "batch", confirmedAt: "2026-12-01T00:00:00Z", quantity: 1, fitShown: 1, liveShown: 0 };
  const render = (state: string) => act(() => root.render(createElement(OverInviteBatches, {
    batches: [{ ...batch, progress: tallyItems([{ state, reason_class: null }]) }],
    retryAction: action, stopAction: action, unknownRetryAction: action, renderedAt: Date.now(),
  })));
  try {
    await render("pending");
    expect(node.textContent).toContain("Waiting invitations have not been sent.");
    expect(node.textContent).not.toMatch(/background/);
    const button = [...node.querySelectorAll("button")].find((b) => b.textContent === "Refresh status")!;
    expect(button.type).toBe("button");
    expect(button.closest("form")).toBeNull();
    await act(async () => button.click());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(action).not.toHaveBeenCalled();
    await render("sent");
    expect(node.textContent).not.toContain("Waiting invitations have not been sent.");
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
