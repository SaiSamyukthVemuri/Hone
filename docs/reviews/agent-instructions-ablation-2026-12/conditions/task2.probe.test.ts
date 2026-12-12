// @vitest-environment jsdom
// Hidden behavioural probe for the dashboard pinned-note task. Name-agnostic: it finds controls by role and text.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardQuickPin } from "@/app/(app)/dashboard/dashboard-quick-pin";
import { CONTROL_MIN_TOUCH } from "@/components/ui/control-base";

const { add, edit, remove } = vi.hoisted(() => ({ add: vi.fn(), edit: vi.fn(), remove: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/pinned-notes-actions", () => ({
  addClientPinnedNoteAction: add,
  editClientPinnedNoteAction: edit,
  removeClientPinnedNoteAction: remove,
}));

const notes = [
  { id: "mine", text: "Winter travel", created_by_practitioner_id: "practitioner" },
  { id: "theirs", text: "Morning visits", created_by_practitioner_id: "alex" },
];
let host: HTMLDivElement;
let root: Root;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  vi.resetAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = (isOwner: boolean) =>
  act(() => root.render(createElement(DashboardQuickPin, {
    clientId: "client", clientName: "Morgan", viewer: { isOwner, practitionerId: "practitioner" }, pinnedNotes: notes,
  })));
const label = (el: Element) => `${el.getAttribute("aria-label") ?? ""} ${el.textContent ?? ""}`;
const buttons = (scope: ParentNode = host) => [...scope.querySelectorAll("button")];
const isDelete = (b: Element) => /delete|remove/i.test(label(b));
const deleteControls = () => buttons().filter(isDelete);
// The open editor: the nearest form or list row around the textarea. Delete controls must live inside it.
const editor = () => host.querySelector("textarea")?.closest("form, li, [role=dialog]") ?? null;
const editorDeletes = () => {
  const e = editor();
  return e ? buttons(e).filter(isDelete) : [];
};
const openEditor = (text: string) => {
  const b = buttons().find((el) => /edit/i.test(label(el)) && label(el).includes(text));
  if (!b) throw new Error(`no Edit control for ${text}`);
  act(() => b.click());
};
const dialog = () => host.ownerDocument.querySelector('[role="alertdialog"], [role="dialog"]');
const inDialog = (re: RegExp) => {
  const d = dialog();
  const b = d && buttons(d).find((el) => re.test(el.textContent?.trim() ?? ""));
  if (!b) throw new Error(`no dialog button ${re}`);
  return b;
};
const typeText = (text: string) => {
  const field = host.querySelector("textarea")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("probe: dashboard pinned note delete lives in the editor", () => {
  it("P1 the note rows show no delete control to anyone", () => {
    for (const isOwner of [false, true]) {
      render(isOwner);
      expect(deleteControls()).toHaveLength(0);
    }
  });

  it("P2 the owner's editor offers delete; a non-owner's does not", () => {
    render(true);
    openEditor("Morning visits");
    expect(editorDeletes()).toHaveLength(1);
    expect(deleteControls()).toHaveLength(1);
    render(false);
    openEditor("Winter travel");
    expect(deleteControls()).toHaveLength(0);
  });

  it("P3 the editor's delete control meets the 44px touch floor", () => {
    render(true);
    openEditor("Morning visits");
    const [del] = editorDeletes();
    expect(del.className.split(/\s+/)).toEqual(expect.arrayContaining(CONTROL_MIN_TOUCH.split(/\s+/)));
  });

  it("P4 cancelling the confirmation deletes nothing and keeps the draft", () => {
    render(true);
    openEditor("Winter travel");
    typeText("half-typed change");
    act(() => editorDeletes()[0].click());
    expect(dialog()).not.toBeNull();
    act(() => inDialog(/cancel|keep/i).click());
    expect(remove).not.toHaveBeenCalled();
    expect(host.querySelector("textarea")?.value).toBe("half-typed change");
  });

  it("P5 confirming deletes exactly once through the existing action", async () => {
    render(true);
    remove.mockResolvedValue({ ok: true });
    openEditor("Winter travel");
    act(() => editorDeletes()[0].click());
    await act(async () => inDialog(/delete|remove/i).click());
    expect(remove).toHaveBeenCalledTimes(1);
    expect(edit).not.toHaveBeenCalled();
  });
});
