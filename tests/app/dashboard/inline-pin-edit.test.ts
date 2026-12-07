// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardQuickPin } from "@/app/(app)/dashboard/dashboard-quick-pin";
import { buttonClasses } from "@/components/ui/button";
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
  { id: "legacy", text: "Phone for openings", created_by_practitioner_id: null },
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

function render(isOwner: boolean, pinnedNotes = notes) {
  act(() => root.render(createElement(DashboardQuickPin, {
    clientId: "client", clientName: "Morgan", viewer: { isOwner, practitionerId: "practitioner" }, pinnedNotes,
  })));
}

function button(label: string) {
  const target = [...host.querySelectorAll("button")].find(el => (el.getAttribute("aria-label") ?? el.textContent) === label);
  if (!target) throw new Error(`Missing button ${label}`);
  return target;
}

function type(text: string) {
  const field = host.querySelector("textarea")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return field;
}

describe("inline dashboard pinned notes", () => {
  it("shows every pin once and offers edit only to its author or the owner", () => {
    render(false);
    expect([...host.querySelectorAll("li")].map(el => el.textContent?.replace(/Edit$/, ""))).toEqual(notes.map(n => n.text));
    expect(host.querySelectorAll('button[aria-label^="Edit pinned note"]')).toHaveLength(1);
    render(true);
    expect(host.querySelectorAll('button[aria-label^="Edit pinned note"]')).toHaveLength(3);
  });

  // Chloe (via Sam, 6 Dec 2026): the dashboard row shows Edit only; Delete lives inside the editor as a red
  // "Delete note" behind the existing confirmation. Who may delete is unchanged: the owner only.
  const confirmIn = (label: string) => {
    const dialog = host.ownerDocument.querySelector('[role="alertdialog"]');
    const target = dialog && [...dialog.querySelectorAll("button")].find(el => el.textContent?.trim() === label);
    if (!target) throw new Error(`Missing dialog button ${label}`);
    return target;
  };
  const deleteInEditor = () => host.querySelector<HTMLButtonElement>('button[aria-label^="Delete note for Morgan"]');

  it("the row offers no delete control to anyone; only Edit", () => {
    for (const isOwner of [false, true]) {
      render(isOwner);
      expect(host.querySelectorAll('button[aria-label^="Delete"]')).toHaveLength(0);
      expect([...host.querySelectorAll("li button")].map(el => el.textContent)).toEqual(isOwner ? ["Edit", "Edit", "Edit"] : ["Edit"]);
    }
  });

  it("the editor shows a red Delete note only to the owner", () => {
    render(true);
    act(() => button("Edit pinned note for Morgan: Morning visits").click());
    const del = deleteInEditor();
    expect(del?.textContent).toBe("Delete note");
    expect(del?.getAttribute("aria-label")).toBe("Delete note for Morgan: Morning visits");
    expect(del?.type).toBe("button");
    expect(del?.dataset.pinnedNoteDelete).toBe("");
    // DESIGN.md 44px touch floor: on the Button primitive (danger), whose CONTROL_MIN_TOUCH is min-h-[44px].
    expect(del?.className.split(" ")).toEqual(expect.arrayContaining(CONTROL_MIN_TOUCH.split(" ")));
    expect(del?.className).toContain(buttonClasses({ variant: "danger", size: "sm" }));
    act(() => button("Cancel").click());

    render(false);
    act(() => button("Edit pinned note for Morgan: Winter travel").click());
    expect(host.querySelector("textarea")).not.toBeNull();
    expect(deleteInEditor()).toBeNull();
    expect([...host.querySelectorAll("button")].some(el => /delete/i.test(el.textContent ?? ""))).toBe(false);
  });

  it("cancelling the confirmation deletes nothing and leaves the editor open with its text", () => {
    render(true);
    act(() => button("Edit pinned note for Morgan: Winter travel").click());
    type("half-typed change");
    act(() => deleteInEditor()!.click());
    expect(remove).not.toHaveBeenCalled();
    expect(host.ownerDocument.querySelector('[role="alertdialog"]')?.textContent).toContain("Delete pinned note?");
    act(() => confirmIn("Cancel").click());
    expect(host.ownerDocument.querySelector('[role="alertdialog"]')).toBeNull();
    expect(remove).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
    expect(host.querySelector("textarea")?.value).toBe("half-typed change");
  });

  it("cancelling the editor leaves the note exactly as it was and calls no action", () => {
    render(true);
    act(() => button("Edit pinned note for Morgan: Winter travel").click());
    type("something else");
    act(() => button("Cancel").click());
    expect(host.querySelector("textarea")).toBeNull();
    expect([...host.querySelectorAll("li")].map(el => el.textContent?.replace(/Edit$/, ""))).toEqual(notes.map(n => n.text));
    expect(remove).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it("confirming deletes exactly the selected note through the existing remove action", async () => {
    render(true);
    remove.mockResolvedValue({ ok: true });
    act(() => button("Edit pinned note for Morgan: Winter travel").click());
    act(() => deleteInEditor()!.click());
    await act(async () => confirmIn("Delete note").click());
    expect(remove).toHaveBeenCalledTimes(1);
    const form = remove.mock.calls[0][0] as FormData;
    expect([...form.entries()]).toEqual([["client_id", "client"], ["note_id", "mine"]]);
    expect(edit).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("Winter travel");
    expect(host.textContent).toContain("Morning visits");
    expect(host.ownerDocument.querySelector('[role="alertdialog"]')).toBeNull();
  });

  // The Add editor must stay the SAME component instance when the list crosses empty <-> non-empty, or a typed draft is lost.
  it("keeps a new note's draft when the pinned list goes from empty to one note and back", () => {
    render(true, []);
    act(() => button("Add pinned note for Morgan").click());
    const draft = type("Prefers mornings");
    render(true, [notes[0]]);
    expect(host.querySelector("textarea")).toBe(draft);
    expect(draft.value).toBe("Prefers mornings");
    render(true, []);
    expect(host.querySelector("textarea")).toBe(draft);
    expect(draft.value).toBe("Prefers mornings");
  });

  it("keeps a new note's draft when the owner deletes the last existing note", async () => {
    render(true, [notes[0]]);
    remove.mockResolvedValue({ ok: true });
    act(() => button("Add pinned note for Morgan").click());
    const draft = type("Prefers mornings");
    act(() => button("Edit pinned note for Morgan: Winter travel").click());
    act(() => deleteInEditor()!.click());
    await act(async () => confirmIn("Delete note").click());
    expect(host.textContent).not.toContain("Winter travel");
    expect(host.querySelector('textarea[aria-label="Pinned note for Morgan"]')).toBe(draft);
    expect(draft.value).toBe("Prefers mornings");
  });

  it("uses the original text seen when opened even if another practitioner edits it while open", async () => {
    render(false);
    act(() => button("Edit pinned note for Morgan: Winter travel").click());
    expect(host.querySelector("textarea")?.value).toBe("Winter travel");
    type("Back in December");
    render(false, notes.map(n => n.id === "mine" ? { ...n, text: "Newer note from another device" } : n));
    edit.mockRejectedValue(new Error("conflict"));
    await act(async () => button("Save pinned note").click());
    expect(edit).toHaveBeenCalledTimes(1);
    const data = edit.mock.calls[0][0] as FormData;
    expect(Object.fromEntries(data)).toEqual({ client_id: "client", note_id: "mine", original_text: "Winter travel", text: "Back in December" });
    expect(add).not.toHaveBeenCalled();
    expect(host.querySelector("[role=alert]")?.textContent).toContain("Refresh");
    expect(host.querySelector("textarea")?.value).toBe("Back in December");
    act(() => button("Cancel").click());
    expect(host.textContent).toContain("Newer note from another device");
  });

  it("saves a new pin through the existing add action without any edit metadata", async () => {
    render(false);
    act(() => button("Add pinned note for Morgan").click());
    type("Available after 4 pm");
    await act(async () => button("Save pinned note").click());
    expect(Object.fromEntries(add.mock.calls[0][0] as FormData)).toEqual({ client_id: "client", text: "Available after 4 pm" });
    expect(edit).not.toHaveBeenCalled();
    expect(host.querySelector("textarea")).toBeNull();
  });
  // The refreshed page tree after a save can arrive late or never; the saved note must not depend on it.
  it("draws a newly saved pin from the action's result when no refreshed tree ever arrives", async () => {
    render(true, []);
    add.mockResolvedValue({ id: "new-pin", text: "Allergic to adhesive tape.", created_by_practitioner_id: "practitioner" });
    act(() => button("Add pinned note for Morgan").click());
    type("Allergic to adhesive tape.");
    await act(async () => button("Save pinned note").click());
    expect(host.querySelector("textarea")).toBeNull();
    expect([...host.querySelectorAll("li")].map(el => el.textContent?.replace(/Edit$/, ""))).toEqual(["Allergic to adhesive tape."]);
    expect(host.textContent).toContain("Pinned");
  });

  it("then shows the pin once, not twice, when the refreshed tree carries it", async () => {
    render(true, []);
    add.mockResolvedValue({ id: "new-pin", text: "Allergic to adhesive tape.", created_by_practitioner_id: "practitioner" });
    act(() => button("Add pinned note for Morgan").click());
    type("Allergic to adhesive tape.");
    await act(async () => button("Save pinned note").click());
    render(true, [{ id: "new-pin", text: "Allergic to adhesive tape.", created_by_practitioner_id: "practitioner" }]);
    expect(host.querySelectorAll("li")).toHaveLength(1);
    render(true, [{ id: "new-pin", text: "Changed elsewhere", created_by_practitioner_id: "practitioner" }]);
    expect([...host.querySelectorAll("li")].map(el => el.textContent?.replace(/Edit$/, ""))).toEqual(["Changed elsewhere"]);
  });

  it("draws an edited pin from the action's result when no refreshed tree arrives, and keeps the editor open on failure", async () => {
    render(false);
    edit.mockRejectedValueOnce(new Error("conflict"));
    act(() => button("Edit pinned note for Morgan: Winter travel").click());
    type("Back in December");
    await act(async () => button("Save pinned note").click());
    expect(host.querySelector("[role=alert]")).not.toBeNull();
    expect(host.querySelector("textarea")?.value).toBe("Back in December");
    edit.mockResolvedValue({ id: "mine", text: "Back in December", created_by_practitioner_id: "practitioner" });
    await act(async () => button("Save pinned note").click());
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.textContent).toContain("Back in December");
    expect(host.textContent).not.toContain("Winter travel");
  });
});
