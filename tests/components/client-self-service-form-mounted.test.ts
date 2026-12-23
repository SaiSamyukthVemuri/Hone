// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.fn();
vi.mock("@/app/(app)/settings/studio/actions", () => ({ setClientSelfServiceAction: (data: FormData) => save(data) }));
const { ClientSelfServiceForm } = await import("@/app/(app)/settings/studio/ClientSelfServiceForm");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  save.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
async function mount(studioManaged = false) {
  await act(async () => root.render(createElement(ClientSelfServiceForm, { initial: { cancellation: true, reschedule: false }, studioManaged })));
  const [cancel, reschedule] = host.querySelectorAll<HTMLInputElement>('input[role="switch"]');
  return { cancel: cancel!, reschedule: reschedule! };
}

describe("client self-service switches", () => {
  it("sends both choices as words, shows the pressed one as busy, and confirms only after the save", async () => {
    let finish!: (value: unknown) => void;
    save.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { cancel, reschedule } = await mount();
    await act(async () => cancel.click());
    expect(Object.fromEntries(save.mock.calls[0]![0].entries())).toEqual({ client_cancellation_enabled: "false", client_reschedule_enabled: "false" });
    expect(cancel.getAttribute("aria-busy")).toBe("true");
    await act(async () => cancel.click());
    expect(reschedule.disabled).toBe(true);
    expect(save).toHaveBeenCalledOnce();
    expect(host.textContent).not.toContain("settings saved");
    await act(async () => finish({ ok: true }));
    expect(cancel.checked).toBe(false);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Client self-service settings saved.");
  });
  it.each([
    ["a refused save", () => save.mockResolvedValue({ ok: false, error: "Try again." })],
    ["a dropped connection", () => save.mockRejectedValue(new Error("network"))],
  ])("%s puts the switch back and says so", async (_name, arrange) => {
    arrange();
    const { cancel } = await mount();
    await act(async () => cancel.click());
    expect(cancel.checked).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    expect(host.textContent).not.toContain("settings saved");
  });
  it("cannot be changed while the studio manages appointments, and says why", async () => {
    const { cancel, reschedule } = await mount(true);
    expect([cancel.disabled, reschedule.disabled]).toEqual([true, true]);
    expect(host.textContent).toContain("apply again when you turn it off");
  });
});
