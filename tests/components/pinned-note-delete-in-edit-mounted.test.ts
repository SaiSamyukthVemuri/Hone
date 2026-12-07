// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientPinnedNote } from "@/lib/types/database";

// Chloe (via Sam, 6 Dec 2026): "Delete note" lives INSIDE the pinned note's Edit panel, as a red destructive action behind a confirmation.
// Who may delete is unchanged (owner only, pinnedNotePermissions); the row itself carries no delete control any more.
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ClientPinnedNotesCard } = await import("@/components/client-pinned-notes-card");
const { buttonClasses } = await import("@/components/ui/button");
const { CONTROL_MIN_TOUCH } = await import("@/components/ui/control-base");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTE = { id: "note-1", text: "Allergic to lidocaine", created_by_practitioner_id: "author-1" } as unknown as ClientPinnedNote;
const ok = async () => ({ ok: true as const, data: undefined });

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
});

async function mount(viewer: { isOwner: boolean; practitionerId: string }) {
  const removeAction = vi.fn(async () => ({ ok: true as const }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(ClientPinnedNotesCard, { clientId: "c1", viewer, notes: [NOTE], addAction: ok, editAction: ok, removeAction }));
  });
  return removeAction;
}
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const byText = (t: string) => buttons().find((b) => b.textContent?.trim() === t) ?? null;
const click = (b: HTMLButtonElement | null) => act(async () => b!.click());
const OWNER = { isOwner: true, practitionerId: "owner-1" };

describe("pinned note: delete inside the Edit panel", () => {
  it("the note row has no delete control; Edit opens a panel with a red Delete note", async () => {
    await mount(OWNER);
    expect(document.querySelector('[aria-label="Remove pinned note"]')).toBeNull();
    expect(byText("Delete note")).toBeNull();
    await click(document.querySelector<HTMLButtonElement>('[aria-label="Edit pinned note"]'));
    const del = byText("Delete note");
    expect(del).not.toBeNull();
    expect(del!.className).toContain("bg-danger-solid");
  });

  it("cancelling the confirmation keeps the note and deletes nothing", async () => {
    const removeAction = await mount(OWNER);
    await click(document.querySelector<HTMLButtonElement>('[aria-label="Edit pinned note"]'));
    await click(byText("Delete note"));
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("Delete this pinned note?");
    await click([...dialog!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Cancel")!);
    expect(removeAction).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.body.textContent).toContain("Allergic to lidocaine");
  });

  it("confirming deletes exactly that note through the existing remove action", async () => {
    const removeAction = await mount(OWNER);
    await click(document.querySelector<HTMLButtonElement>('[aria-label="Edit pinned note"]'));
    await click(byText("Delete note"));
    const dialog = document.querySelector('[role="alertdialog"]')!;
    await click([...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Delete note")!);
    expect(removeAction).toHaveBeenCalledTimes(1);
    const fd = (removeAction.mock.calls[0] as unknown as [FormData])[0];
    expect(fd.get("note_id")).toBe("note-1");
    expect(fd.get("client_id")).toBe("c1");
  });

  it("the editor's Delete note is the shared PinnedNoteDeleteButton the dashboard also uses", async () => {
    await mount(OWNER);
    await click(document.querySelector<HTMLButtonElement>('[aria-label="Edit pinned note"]'));
    const del = byText("Delete note")!;
    expect(del.hasAttribute("data-pinned-note-delete")).toBe(true);
    // DESIGN.md 44px touch floor: the Button primitive's danger/sm recipe, which carries CONTROL_MIN_TOUCH (min-h-[44px]).
    expect(del.className.split(" ")).toEqual(expect.arrayContaining(CONTROL_MIN_TOUCH.split(" ")));
    expect(del.className).toContain(buttonClasses({ variant: "danger", size: "sm" }));
  });

  it("cancelling the editor leaves the note unchanged and calls no action", async () => {
    const removeAction = await mount(OWNER);
    await click(document.querySelector<HTMLButtonElement>('[aria-label="Edit pinned note"]'));
    const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit pinned note"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(field, "something else");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(byText("Cancel"));
    expect(document.querySelector('textarea[aria-label="Edit pinned note"]')).toBeNull();
    expect(removeAction).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Allergic to lidocaine");
    expect(document.body.textContent).not.toContain("something else");
  });

  it("permissions unchanged: a practitioner editing their own note sees no Delete note", async () => {
    await mount({ isOwner: false, practitionerId: "author-1" });
    await click(document.querySelector<HTMLButtonElement>('[aria-label="Edit pinned note"]'));
    expect(byText("Delete note")).toBeNull();
  });
});
