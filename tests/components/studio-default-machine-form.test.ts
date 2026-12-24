// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioDefaultMachineForm, type SaveDefaultMachine } from "@/components/machines/studio-default-machine-form";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const units = [{ deviceId: "u1", displayName: "Room 1 Senior" }, { deviceId: "u2", displayName: "Room 2 Senior" }];
async function mount(initial: string | null, save: ReturnType<typeof vi.fn<SaveDefaultMachine>> = vi.fn<SaveDefaultMachine>(async () => ({ ok: true })), over: object = {}) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(StudioDefaultMachineForm, { units, initial, save, ...over })));
  return save;
}
const select = () => host.querySelector<HTMLSelectElement>('[data-testid="studio-default-machine-select"]')!;
async function choose(value: string) {
  await act(async () => {
    select().value = value;
    select().dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const submit = () => act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });

describe("Settings → Machines: the studio's default machine", () => {
  it("marks the saved default unit by name", async () => {
    await mount("u2");
    expect(host.querySelector('[data-testid="studio-default-machine-current"]')!.textContent).toBe("Default: Room 2 Senior");
    expect([...select().options].map((o) => o.text)).toEqual(["No default", "Room 1 Senior", "Room 2 Senior (default)"]);
  });

  it("saves the chosen physical unit, then marks it", async () => {
    const save = await mount(null);
    await choose("u1");
    await submit();
    expect(save).toHaveBeenCalledWith("u1");
    expect(host.querySelector('[data-testid="studio-default-machine-current"]')!.textContent).toBe("Default: Room 1 Senior");
  });

  it("a refused save keeps the old mark and says why", async () => {
    await mount("u2", vi.fn<SaveDefaultMachine>(async () => ({ ok: false, error: "That machine is retired or no longer registered. Nothing was changed." })));
    await choose("u1");
    await submit();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("retired");
    expect(host.querySelector('[data-testid="studio-default-machine-current"]')!.textContent).toBe("Default: Room 2 Senior");
  });

  it.each([["other machines are on", units], ["no machine is on", []]])("a default whose model is switched off stays visible and can be cleared, when %s", async (_label, listed) => {
    const save = await mount("off", undefined, { units: listed, initialName: "Room 3 Junior" });
    const current = () => host.querySelector('[data-testid="studio-default-machine-current"]')!.textContent;
    expect(current()).toContain("Default: Room 3 Junior");
    expect(current()).toContain("switched off");
    expect(select().value).toBe("off");
    await choose("");
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
    await submit();
    expect(save).toHaveBeenCalledWith(null);
    expect(host.textContent).not.toContain("Room 3 Junior");
  });
});
