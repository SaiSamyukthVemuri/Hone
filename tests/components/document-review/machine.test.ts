// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingDraftFields } from "@/components/machines/setting-draft-fields";
import { APILUS_3G_TEXT_PROFILES } from "@/lib/machines/apilus-3g";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const edit = vi.fn();
function render(key: string, frozen = false) {
  const profile = APILUS_3G_TEXT_PROFILES[0];
  const mode = profile.modes.find(m => m.key === key)!;
  act(() => root.render(createElement(SettingDraftFields, {
    profile, mode, frozen,
    groups: [{ id: "test", channels: [], values: {}, recorded: false }], groupOrdinal: 1,
    editDraft: edit, onAdvanceOrdinal: edit, setValue: edit, flipChannel: edit,
  })));
}
const button = (label: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === label);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_HONE_DOCUMENT_REVIEW", "1");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  edit.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Screen preview in treatment settings", () => {
  it("is absent on frozen, unsupported and flag-off forms", () => {
    render("flash", true);
    expect(button("Read machine screen")).toBeUndefined();
    render("blend");
    expect(button("Read machine screen")).toBeUndefined();
    vi.stubEnv("NEXT_PUBLIC_HONE_DOCUMENT_REVIEW", "");
    render("flash");
    expect(button("Read machine screen")).toBeUndefined();
  });
  it("compares to the chosen mode, clears on change and leaves settings alone", async () => {
    render("flash");
    await act(async () => button("Read machine screen")!.click());
    await act(async () => { await import("@/components/document-review/Reader"); });
    const area = host.querySelector<HTMLTextAreaElement>("textarea[aria-label='Document text']")!;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    function check(lines: string) {
      act(() => {
        set.call(area, lines);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
      act(() => button("Check fields")!.click());
    }
    check("Senior 3G\nMicroFlash\nH.F. time 0.040 s\nH.F. intensity 32%\nPulse 2");
    expect(host.textContent).toContain("does not match");
    expect(host.querySelector("dd[data-field]")).toBeNull();
    check("Senior 3G\nThermo Flash\nH.F. time 0.04 s\nH.F. intensity 32%\nPulse 2");
    expect(host.querySelector('dd[data-field="hf_pulse_time"]')?.textContent).toBe("0.04");
    expect(host.querySelector('section[aria-label="Document review"] input[type="checkbox"]')).toBeNull();
    render("microflash");
    expect(host.querySelector("textarea[aria-label='Document text']")).toBeNull();
    expect(button("Read machine screen")).toBeDefined();
    expect(edit).not.toHaveBeenCalled();
  });
});
