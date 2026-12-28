// @vitest-environment jsdom
import { act, createElement, type ComponentProps, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Option, OptionGroup } from "@/components/ui/option";
import { Switch, SwitchRow } from "@/components/ui/switch";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
function form(...children: ReactElement[]) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement("form", null, ...children)));
}
const sent = () => [...new FormData(host.querySelector("form")!).entries()];
const named = (id: string | null) => id!.split(" ").map((i) => document.getElementById(i)!.textContent).join(" ");
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; });

describe("Switch", () => {
  it.each([
    { defaultChecked: true },
    { defaultChecked: false },
    { defaultChecked: true, value: "true" },
    { defaultChecked: true, value: "yes" },
    { defaultChecked: true, disabled: true },
  ])("sends exactly what a plain checkbox sends: %o", (props) => {
    form(createElement("input", { key: "c", type: "checkbox", name: "plain", ...props }), createElement(Switch, { key: "s", name: "plain", ...props }));
    const all = sent();
    expect(all.length).toBe(props.defaultChecked && !props.disabled ? 2 : 0);
    expect(all[0]).toEqual(all[1]);
  });

  it("is a named, described switch that its whole row turns on", () => {
    form(createElement(SwitchRow, { key: "r", name: "reminders", label: "Reminders", description: "Sent the day before." }));
    const input = host.querySelector<HTMLInputElement>('[role="switch"]')!;
    expect(named(input.getAttribute("aria-labelledby"))).toBe("Reminders");
    expect(named(input.getAttribute("aria-describedby"))).toBe("Sent the day before.");
    act(() => host.querySelector("label")!.click());
    expect(sent()).toEqual([["reminders", "on"]]);
  });

  it("while pending it says so, ignores a press and keeps focus and its value", () => {
    const onChange = vi.fn();
    form(createElement(Switch, { key: "s", name: "reminders", pending: true, defaultChecked: true, onChange }));
    const input = host.querySelector("input")!;
    expect(sent()).toEqual([["reminders", "on"]]);
    act(() => { input.focus(); input.click(); });
    expect(input.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(sent()).toEqual([["reminders", "on"]]);
  });

  it.each([true, false])("ignores repeated presses while saving %s and accepts the very next press", (checked) => {
    const onChange = vi.fn();
    const control = (pending: boolean) => createElement(Switch, { key: "s", checked, pending, onChange });
    form(control(true));
    const input = host.querySelector("input")!;
    for (let n = 0; n < 3; n++) {
      act(() => input.click());
      expect(input.checked).toBe(checked);
    }
    expect(onChange).not.toHaveBeenCalled();
    act(() => root!.render(createElement("form", null, control(false))));
    act(() => input.click());
    expect(onChange).toHaveBeenCalledOnce();
  });
});

describe("Option", () => {
  it("radio options send one value and are a named group", () => {
    const tip = (value: string, defaultChecked = false) => createElement(Option, { key: value, kind: "radio", name: "tip", value, label: `${value}%`, defaultChecked });
    const group: ComponentProps<typeof OptionGroup> = { legend: "Tip", children: [tip("10", true), tip("20")] };
    form(createElement(OptionGroup, group));
    expect(host.querySelector("fieldset legend")!.textContent).toBe("Tip");
    act(() => host.querySelectorAll("label")[1]!.click());
    expect(sent()).toEqual([["tip", "20"]]);
  });

  it("a radio lies over its own tick mark, and the words beside it stay free to press", () => {
    form(createElement(Option, { key: "a", kind: "radio", name: "tip", value: "10", label: "10%" }), createElement(Option, { key: "b", kind: "radio", name: "tip", value: "20", label: "20%", disabled: true }));
    for (const input of host.querySelectorAll("input")) {
      expect([...input.classList]).toEqual(expect.arrayContaining(["absolute", "inset-y-0", "left-0", "h-full", "w-10", "z-10", "opacity-0"]));
      expect(input.classList).not.toContain("sr-only");
      expect(input.closest("label")!.classList).toContain("relative");
    }
  });

  it("button options report the pressed one", () => {
    const onClick = vi.fn();
    form(createElement(Option, { key: "a", kind: "button", label: "Card", selected: true, onClick }), createElement(Option, { key: "b", kind: "button", label: "Cash", selected: false, onClick }));
    const [card, cash] = [...host.querySelectorAll("button")];
    expect([card!.getAttribute("aria-pressed"), cash!.getAttribute("aria-pressed")]).toEqual(["true", "false"]);
    act(() => cash!.click());
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([]);
  });

  it.each(["radio", "button"] as const)("a %s option with a reason is unavailable and the reason is its description", (kind) => {
    const onClick = vi.fn();
    const common = { key: "a", label: "Payment link", disabledReason: "No email is saved." };
    form(kind === "radio" ? createElement(Option, { ...common, kind, name: "method", value: "link", defaultChecked: true }) : createElement(Option, { ...common, kind, selected: false, onClick }));
    const control = host.querySelector<HTMLInputElement | HTMLButtonElement>("input,button")!;
    expect(control.disabled).toBe(true);
    expect(named(control.getAttribute("aria-labelledby"))).toBe("Payment link");
    expect(named(control.getAttribute("aria-describedby"))).toBe("No email is saved.");
    act(() => control.click());
    expect(onClick).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
  });
});
