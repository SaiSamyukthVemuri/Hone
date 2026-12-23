// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MachineRegisterForm, reconcileProfileId } = await import("@/components/machines/machine-register-form");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const A = { profileId: "model-a", label: "Maker Alpha" };
const X = { profileId: "model-x", label: "Dectro xCell" };
let host: HTMLElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); host = root = null; });
const setValue = (el: HTMLInputElement | HTMLSelectElement, value: string) => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  act(() => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value); el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
};
describe("reconcileProfileId", () => {
  it("keeps a choice that is still listed and falls back to the first listed model otherwise", () => {
    expect(reconcileProfileId("model-x", [A, X])).toBe("model-x");
    expect(reconcileProfileId("model-x", [A])).toBe("model-a");
    expect(reconcileProfileId("model-x", [])).toBe("");
  });
});
describe("the form acts on the model the menu shows", () => {
  it("after the chosen model leaves the list, a submit registers the model now shown, never the removed one", async () => {
    const register = vi.fn(async () => ({ ok: true }));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(MachineRegisterForm, { models: [A, X], register } as never)));
    const select = () => host!.querySelector<HTMLSelectElement>("#machine-model")!;
    setValue(select(), "model-x");
    expect(select().value).toBe("model-x");
    act(() => root!.render(createElement(MachineRegisterForm, { models: [A], register } as never)));
    expect(select().value).toBe("model-a");
    setValue(host!.querySelector<HTMLInputElement>("#machine-name")!, "Room 2");
    await act(async () => { host!.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith({ profileId: "model-a", displayName: "Room 2" });
  });
});
describe("a model that has its own fixed name", () => {
  it("asks for no name and registers under the fixed one; another model still needs a name", async () => {
    const register = vi.fn(async () => ({ ok: true }));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const pur = { profileId: "model-pur", label: "Apilus xCell Pur" };
    act(() => root!.render(createElement(MachineRegisterForm, { models: [pur, A], fixedNames: { "model-pur": "Apilus xCell Pur" }, register } as never)));
    const submit = () => act(async () => { host!.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    expect(host!.querySelector("#machine-name")).toBeNull();
    await submit();
    expect(register.mock.calls).toEqual([[{ profileId: "model-pur", displayName: "Apilus xCell Pur" }]]);
    setValue(host!.querySelector<HTMLSelectElement>("#machine-model")!, "model-a");
    expect(host!.querySelector("#machine-name")).not.toBeNull();
    await submit();
    expect(register).toHaveBeenCalledTimes(1);
    expect(host!.textContent).toContain("Give the machine a name between 1 and 80 characters.");
  });
});
