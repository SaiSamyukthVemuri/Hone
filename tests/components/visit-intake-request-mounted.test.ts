// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// HON-44 follow-up, CI #1968 (iPad portrait): requesting an intake from the visit
// revalidates the visit, and the refreshed page now HAS an intake on file. The
// card's result (the new link and Copy link) must survive that refresh instead
// of vanishing with the "no intake" condition. Only the server action is stood in.

const action = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/clients/[id]/intake/actions", () => ({ requestIntakeUpdateAction: action }));

import { VisitIntakeRequest } from "@/app/(app)/calendar/[id]/VisitIntakeRequest";

let root: Root | null = null;
let host: HTMLElement | null = null;
const props = (noIntake: boolean) => ({ clientId: "c-1", clientHasEmail: false, noIntake });
const render = (noIntake: boolean) => act(() => root!.render(createElement(VisitIntakeRequest, props(noIntake))));
const mount = (noIntake: boolean) => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  render(noIntake);
};
const button = (name: string) =>
  [...host!.querySelectorAll("button")].find((b) => b.textContent?.trim() === name) ?? null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  action.mockReset();
});

describe("visit-level Request intake", () => {
  it("is not offered when the client already has an intake on file", () => {
    mount(false);
    expect(host!.textContent).toBe("");
  });

  it("keeps the created link after the visit refreshes with the new intake on file", async () => {
    action.mockResolvedValue({ ok: true, intakeId: "i-1", intakeUrl: "http://localhost/intake/synthetic", emailSent: false });
    mount(true);
    act(() => button("Send a new intake form")!.click());
    await act(async () => {
      button("Create new intake request")!.click();
      await Promise.resolve();
    });
    expect(action).toHaveBeenCalledTimes(1);
    expect(button("Copy link")).not.toBeNull();

    // The server action's revalidation re-renders the visit: an intake now exists.
    render(false);
    expect(host!.textContent).toContain("New intake created.");
    expect(host!.textContent).toContain("http://localhost/intake/synthetic");
    expect(button("Copy link")).not.toBeNull();
  });
});
