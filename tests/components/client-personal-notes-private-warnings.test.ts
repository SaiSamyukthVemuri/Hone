// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { ClientPersonalNotesEditor } = await import("@/components/client-personal-notes-editor");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAVED = "SYNTHETIC-WARNING-SAVED";
const EDITED = "SYNTHETIC-WARNING-EDITED";

type Action = (fd: FormData) => Promise<{ ok: true } | { ok: false; error: string }>;
const editor = (action: Action, privateWarnings = SAVED, checkAction = vi.fn<() => Promise<"matched" | "unchanged" | "conflict" | "unavailable">>()) =>
  createElement(ClientPersonalNotesEditor, {
    clientId: "client-synthetic",
    initial: { personal_notes: "synthetic personal note", private_warnings: privateWarnings },
    action, checkAction,
  });

const mounts: HTMLElement[] = [];
function render(el: ReturnType<typeof createElement>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mounts.push(host);
  act(() => createRoot(host).render(el));
  return host;
}
afterEach(() => {
  mounts.splice(0).forEach((m) => m.remove());
});

const details = (h: HTMLElement) => h.querySelector<HTMLDetailsElement>('[data-testid="private-warnings"]')!;
const warningsField = (h: HTMLElement) => h.querySelector<HTMLTextAreaElement>('textarea[name="private_warnings"]');
async function setOpen(h: HTMLElement, open: boolean) {
  await act(async () => {
    details(h).open = open;
    details(h).dispatchEvent(new Event("toggle"));
  });
}
async function type(ta: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, value);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function save(h: HTMLElement) {
  await act(async () => {
    h.querySelector("form")!.requestSubmit();
  });
}

describe("private warnings are closed by default and carry no text while collapsed", () => {
  it("server markup: the disclosure is closed and neither the warning text nor its field is rendered", () => {
    const html = renderToStaticMarkup(editor(vi.fn()));
    expect(html).toContain("Private warnings");
    expect(html).not.toContain(SAVED);
    expect(html).not.toContain('name="private_warnings"');
    expect(html).not.toMatch(/<details[^>]*\sopen(=|>|\s)/);
  });

  it("opening mounts the saved text; closing unmounts it again", async () => {
    const h = render(editor(vi.fn()));
    expect(details(h).open).toBe(false);
    expect(h.innerHTML).not.toContain(SAVED);
    await setOpen(h, true);
    expect(warningsField(h)?.value).toBe(SAVED);
    await setOpen(h, false);
    expect(warningsField(h)).toBeNull();
    expect(h.innerHTML).not.toContain(SAVED);
  });
});

describe("an authorized user can reveal, edit, collapse and save without losing edits", () => {
  it("an edit survives close and reopen, and Save while collapsed sends the edited text", async () => {
    const action = vi.fn<Action>(async () => ({ ok: true }));
    const h = render(editor(action));
    await setOpen(h, true);
    await type(warningsField(h)!, EDITED);
    await setOpen(h, false);
    expect(h.innerHTML).not.toContain(EDITED);
    await setOpen(h, true);
    expect(warningsField(h)?.value).toBe(EDITED);
    await setOpen(h, false);
    await save(h);
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.calls[0]![0].get("private_warnings")).toBe(EDITED);
  });

  it("saving personal notes without ever opening the warnings sends no warnings field, so nothing is cleared", async () => {
    const action = vi.fn<Action>(async () => ({ ok: true }));
    const h = render(editor(action));
    await save(h);
    expect(action).toHaveBeenCalledTimes(1);
    const fd = action.mock.calls[0]![0];
    expect(fd.get("personal_notes")).toBe("synthetic personal note");
    expect(fd.has("private_warnings")).toBe(false);
  });
});

describe("personal notes read as text until Edit", () => {
  it("shows the saved text with no editor; Edit opens the editor with it; Cancel closes it", async () => {
    const h = render(editor(vi.fn()));
    expect(h.querySelector('textarea[name="personal_notes"]')).toBeNull();
    expect(h.querySelector('[data-testid="personal-notes-text"]')?.textContent).toBe("synthetic personal note");
    await act(async () => {
      h.querySelector<HTMLButtonElement>('button[aria-label="Edit personal notes"]')!.click();
    });
    expect(h.querySelector<HTMLTextAreaElement>('textarea[name="personal_notes"]')?.value).toBe("synthetic personal note");
    await act(async () => {
      [...h.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click();
    });
    expect(h.querySelector('textarea[name="personal_notes"]')).toBeNull();
  });
});

async function editNotes(h: HTMLElement) {
  await act(async () => h.querySelector<HTMLButtonElement>('[aria-label="Edit personal notes"]')!.click());
  const notes = h.querySelector<HTMLTextAreaElement>('textarea[name="personal_notes"]')!;
  await type(notes, "my new draft");
  return notes;
}

describe("lost replies to personal note saves", () => {
  it.each([
    new TypeError("Failed to fetch"),
    new TypeError("network error"),
    new Error("An unexpected response was received from the server."),
  ])("keeps the text and checks the original save without replaying it for %s", async error => {
    const action = vi.fn<Action>().mockRejectedValueOnce(error);
    const check = vi.fn<() => Promise<"matched">>().mockResolvedValue("matched");
    const h = render(editor(action, SAVED, check));
    const notes = await editNotes(h);
    await setOpen(h, true);
    await type(warningsField(h)!, EDITED);
    await setOpen(h, false);
    await save(h);
    expect(h.querySelector('[role="alert"]')?.textContent).toMatch(/could not confirm/i);
    expect(h.innerHTML).not.toContain(EDITED);
    expect(notes.value).toBe("my new draft");
    expect(check).not.toHaveBeenCalled();
    expect(h.querySelector('button[type="submit"]')?.textContent).toBe("Check save");
    await save(h);
    expect(check).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledTimes(1);
    expect(h.querySelector('[data-testid="personal-notes-text"]')?.textContent).toBe("my new draft");
    expect(h.textContent).toContain("Saved.");
    expect(h.innerHTML).not.toContain(EDITED);
  });

  it("keeps newer edits when a lost save is confirmed, including after another interruption", async () => {
    const action = vi.fn<Action>().mockRejectedValueOnce(new TypeError("Load failed")).mockResolvedValue({ok:true});
    const check = vi.fn<() => Promise<"matched">>().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue("matched");
    const h = render(editor(action, SAVED, check));
    const notes = await editNotes(h);
    await save(h);
    await type(notes, "newer text");
    await save(h);
    await save(h);
    expect(action).toHaveBeenCalledTimes(1);
    expect(notes.value).toBe("newer text");
    expect(h.textContent).not.toContain("Saved.");
    await save(h);
    expect(action.mock.calls[1]![0].get("personal_notes")).toBe("newer text");
  });

  it("does not overwrite a concurrent edit and requires a separate Save if unchanged", async () => {
    const action = vi.fn<Action>().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({ok:true});
    const check = vi.fn<() => Promise<"conflict" | "unchanged">>().mockResolvedValueOnce("conflict").mockResolvedValue("unchanged");
    const h = render(editor(action, SAVED, check));
    const notes = await editNotes(h);
    await save(h);
    await save(h);
    expect(h.querySelector('[role="alert"]')?.textContent).toMatch(/changed/i);
    expect(notes.value).toBe("my new draft");
    await save(h);
    expect(action).toHaveBeenCalledTimes(1);
    expect(h.querySelector('button[type="submit"]')?.textContent).toBe("Save");
    await save(h);
    expect(action).toHaveBeenCalledTimes(2);
    expect(h.textContent).toContain("Saved.");
  });
});
