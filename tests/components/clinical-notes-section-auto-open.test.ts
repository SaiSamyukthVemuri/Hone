// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, replace }) }));
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { ClinicalNotesSection } = await import("@/components/clinical-notes-section");

const C = "33333333-3333-4333-8333-333333333333";
const section = { kind: "consultation" as const, label: "Consultation notes", description: "d", placeholder: "p", notes: [], total: 0 };
const noop = (async () => ({ ok: true })) as never;
afterEach(() => replace.mockReset());

describe("the Add consultation note shortcut can open the form again after it was closed (Codex on #2242)", () => {
  it("closing the auto-opened form drops ?note= from the address, and a later shortcut opens it again", async () => {
    window.history.replaceState(null, "", `/clients/${C}?tab=notes&note=consultation`);
    Element.prototype.scrollIntoView = () => undefined;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const props = (autoOpenAdd?: "consultation") => ({ clientId: C, sections: [section], addAction: noop, reviseAction: noop, autoOpenAdd }) as never;
    await act(async () => root.render(createElement(ClinicalNotesSection, props("consultation"))));
    expect(host.querySelector("textarea")).not.toBeNull();

    const cancel = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Cancel")!;
    await act(async () => cancel.click());
    expect(host.querySelector("textarea")).toBeNull();
    expect(replace).toHaveBeenCalledWith(`/clients/${C}?tab=notes`, { scroll: false });

    await act(async () => root.render(createElement(ClinicalNotesSection, props(undefined))));
    await act(async () => root.render(createElement(ClinicalNotesSection, props("consultation"))));
    expect(host.querySelector("textarea")).not.toBeNull();
    await act(async () => root.unmount());
  });

  it("a section that was not auto-opened never rewrites the address", async () => {
    window.history.replaceState(null, "", `/clients/${C}?tab=notes`);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ClinicalNotesSection, { clientId: C, sections: [section], addAction: noop, reviseAction: noop } as never)));
    const add = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Add note")!;
    await act(async () => add.click());
    const cancel = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Cancel")!;
    await act(async () => cancel.click());
    expect(replace).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });
});
