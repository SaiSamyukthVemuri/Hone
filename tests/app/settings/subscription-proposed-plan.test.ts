// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Sam (6 Dec): "Change its plan" from the signup choice lands in the subscription change flow with the chosen plan
// selected. The dialog opens for review; nothing changes until the owner confirms there.
vi.mock("@/app/(app)/settings/subscription/actions", () => ({ changeSubscription: vi.fn() }));
import { SubscriptionControls } from "@/app/(app)/settings/subscription/subscription-controls";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const opened = vi.fn();
beforeEach(() => {
  opened.mockReset();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
    opened();
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
});
afterEach(() => document.body.replaceChildren());

async function mount(props: Partial<Parameters<typeof SubscriptionControls>[0]>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(SubscriptionControls, {
        kind: "tier",
        studioId: "s1",
        studioName: "Twin Solo Studio",
        current: "solo",
        version: "v1",
        soloImpact: null,
        ...props,
      }),
    ),
  );
  return host;
}

it("opens the tier change with the proposed plan selected", async () => {
  const host = await mount({ proposed: "studio" });
  expect(opened).toHaveBeenCalledTimes(1);
  expect(host.querySelector<HTMLInputElement>('input[value="studio"]')!.checked).toBe(true);
  expect(host.textContent).toContain("Switch to Studio");
});

it("does nothing for the current plan, for no proposal, or on the cancel control", async () => {
  await mount({ proposed: "solo" });
  await mount({});
  await mount({ kind: "cancel", proposed: "studio" });
  expect(opened).not.toHaveBeenCalled();
});
