// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// HON-130: the occupied-destination rule of "Keep as new note" and the reopened "this note was revised" editor, rendered for real.
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
const reloadPage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/note-drafts/reload-page", () => ({ reloadPage }));
const { ClinicalNotesSection } = await import("@/components/clinical-notes-section");
const { endIdentity } = await import("@/lib/note-drafts/draft-registry");

const C = "33333333-3333-4333-8333-333333333333";
const N1 = "77777777-7777-4777-8777-777777777777";
const N2 = "88888888-8888-4888-8888-888888888888";
const G1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const G2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const note = (id: string, supersedes: string | null) => ({
  id, client_id: C, studio_id: "s", practitioner_id: "p", kind: "consultation", body: `body ${id}`, areas: [], occurred_at: "2026-11-01T00:00:00Z",
  created_at: "2026-11-01T00:00:00Z", supersedes_note_id: supersedes, author_name: "P", is_superseded: false,
});
const section = (notes: ReturnType<typeof note>[]) => ({ kind: "consultation" as const, label: "Consultation", description: "d", placeholder: "p", notes, total: notes.length } as never);
const noop = async () => ({ ok: false as const, code: "error" as const, error: "x" });

afterEach(() => endIdentity());

async function mount(opts: { notes: ReturnType<typeof note>[]; drafts: unknown[]; discard?: () => Promise<{ ok: boolean }>; save?: () => Promise<unknown> }) {
  const save = vi.fn<(input: unknown) => Promise<unknown>>(opts.save ?? (async () => ({ status: "ok", revision: 1, savedAt: "t", generation: G2 })));
  const discard = vi.fn(opts.discard ?? (async () => ({ ok: true })));
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(ClinicalNotesSection, {
        clientId: C, sections: [section(opts.notes)], addAction: noop, reviseAction: noop,
        drafts: opts.drafts as never, draftActions: { scope: "p:s", save: save as never, discard: discard as never },
      }),
    ),
  );
  return { host, root, save, discard };
}
const click = async (el: Element | undefined | null) => { await act(async () => { (el as HTMLElement).click(); }); };
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

describe("a draft of a note that already has its revision", () => {
  it("reopens as 'the note was revised': read-only text with Discard only (nothing to move), never a plain restore, and is not autosaved", async () => {
    const notes = [note(N1, null), note(N2, N1)]; // N1 was revised by N2
    const draft = { key: { clientId: C, kind: "consultation", target: N1 }, fields: { body: "my old revision text" }, revision: 2, savedAt: "2026-11-02T10:00:00Z", generation: G1 };
    const { host, root, save } = await mount({ notes, drafts: [draft] });
    expect(host.textContent).toMatch(/revised/i);
    expect(button(host, "Keep as new draft")).toBeUndefined();
    expect(button(host, "Keep as new note")).toBeUndefined();
    expect(button(host, "Discard draft")).toBeTruthy();
    expect((host.querySelector("textarea") as HTMLTextAreaElement).readOnly).toBe(true); // the text can be read and copied, not edited
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("my old revision text");
    expect(host.textContent).not.toMatch(/Draft restored/i);
    expect(save).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });
});

describe("a Revise editor whose note gets revised elsewhere while it is open", () => {
  it("a save answered 'cleared' at revision 0 switches the editor to read-only Discard-only mode: no dead Keep as new draft", async () => {
    vi.useFakeTimers();
    const latestNote = note(N1, null); // N1 is the latest note: Revise current opens normally
    const save = vi.fn(async () => ({ status: "cleared", revision: 0 }));
    const { host, root } = await mount({ notes: [latestNote], drafts: [], save });
    await click(button(host, "Revise current"));
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "TYPED BEFORE THE REFUSAL"); ta.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(save).toHaveBeenCalled();
    expect(host.textContent).toMatch(/revised/i);
    expect(button(host, "Keep as new draft")).toBeUndefined();
    expect(button(host, "Discard draft")).toBeTruthy();
    expect((host.querySelector("textarea") as HTMLTextAreaElement).readOnly).toBe(true);
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("TYPED BEFORE THE REFUSAL");
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});

describe("a slow final Save and a remount of the card (tab switch)", () => {
  it("an editor mounted for the key while the Save is still out stays read-only; edits are refused, and after the Save the next typing is a new draft that is sent", async () => {
    vi.useFakeTimers();
    let answer!: (r: unknown) => void;
    const addAction = vi.fn(() => new Promise<unknown>((r) => (answer = r)));
    const save = vi.fn(async (_i: unknown) => ({ status: "ok", revision: 1, savedAt: "t", generation: G1 }));
    const props = { clientId: C, sections: [section([note(N1, null)])], addAction: addAction as never, reviseAction: noop, drafts: [] as never, draftActions: { scope: "p:s", save: save as never, discard: (async () => ({ ok: true })) as never } };
    const set = (el: HTMLTextAreaElement, v: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); });
    const host1 = document.createElement("div");
    document.body.appendChild(host1);
    const root1 = createRoot(host1);
    await act(async () => root1.render(createElement(ClinicalNotesSection, props as never)));
    await click([...host1.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Add note"));
    await set(host1.querySelector("textarea") as HTMLTextAreaElement, "FIRST TEXT");
    await act(async () => { host1.querySelector("form")!.requestSubmit(); }); // the final Save is now out
    await act(async () => root1.unmount()); // a tab switch unmounts the card ...
    const host2 = document.createElement("div");
    document.body.appendChild(host2);
    const root2 = createRoot(host2);
    await act(async () => root2.render(createElement(ClinicalNotesSection, props as never))); // ... and remounts it
    await click([...host2.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Add note"));
    const ta2 = host2.querySelector("textarea") as HTMLTextAreaElement;
    expect(ta2.readOnly).toBe(true); // the registry says an operation of this key is still out
    expect((button(host2, "Cancel") as HTMLButtonElement).disabled).toBe(true);
    await set(ta2, "TYPED WHILE SAVE OUT");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(save.mock.calls.some((c) => JSON.stringify(c).includes("TYPED WHILE SAVE OUT"))).toBe(false); // refused, not queued for a settle to delete
    await act(async () => { answer({ ok: false, code: "error", error: "x" }); }); // the Save ends
    const ta3 = host2.querySelector("textarea") as HTMLTextAreaElement;
    expect(ta3.readOnly).toBe(false);
    await set(ta3, "TYPED AFTER THE SAVE");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(save.mock.calls.some((c) => JSON.stringify(c).includes("TYPED AFTER THE SAVE"))).toBe(true);
    vi.useRealTimers();
    await act(async () => root2.unmount());
  });
});

describe("r4 (Codex P2): the note editor is locked while a Discard is pending", () => {
  it("text typed after clicking Discard is refused (read-only, edits ignored); a FAILED discard leaves the editor and its text unchanged and still sending", async () => {
    vi.useFakeTimers();
    let answer!: (r: { ok: boolean }) => void;
    const discard = () => new Promise<{ ok: boolean }>((r) => (answer = r));
    const draft = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "STORED DRAFT TEXT" }, revision: 2, savedAt: "t", generation: G1 };
    const { host, root, save } = await mount({ notes: [note(N1, null)], drafts: [draft], discard });
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { button(host, "Discard draft")?.click(); });
    expect(ta.readOnly).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "TYPED DURING DISCARD");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(save.mock.calls.some((c) => JSON.stringify(c[0]).includes("TYPED DURING DISCARD"))).toBe(false); // nothing is queued or sent while the Discard is out
    await act(async () => { answer({ ok: false }); }); // the discard FAILED
    expect((host.querySelector("textarea") as HTMLTextAreaElement).readOnly).toBe(false); // unlocked again
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    // the failed Discard hands the CURRENT text over, so it is sent from here on (the unload guard knows it too)
    expect(save.mock.calls.some((c) => JSON.stringify(c[0]).includes("TYPED DURING DISCARD"))).toBe(true);
    expect(host.textContent).toMatch(/Couldn't discard|discard/i);
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});

describe("r4 (Insurance final1716): Discard buttons are disabled while discarding, and text from the frame before the lock reaches the saver", () => {
  it("every action in the status is disabled during a slow Discard; text that reached the body meanwhile is handed to the saver after a FAILED discard", async () => {
    vi.useFakeTimers();
    let answer!: (r: { ok: boolean }) => void;
    const discard = () => new Promise<{ ok: boolean }>((r) => (answer = r));
    const draft = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "STORED DRAFT TEXT" }, revision: 2, savedAt: "t", generation: G1 };
    const { host, root, save } = await mount({ notes: [note(N1, null)], drafts: [draft], discard });
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { button(host, "Discard draft")?.click(); });
    expect((button(host, "Discard draft") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { // the one frame before readOnly applied: the text reaches the body state
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "TYPED IN THE LAST FRAME");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { answer({ ok: false }); });
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("TYPED IN THE LAST FRAME"); // not wiped
    expect((button(host, "Discard draft") as HTMLButtonElement | undefined)?.disabled ?? false).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(save.mock.calls.some((c) => JSON.stringify(c[0]).includes("TYPED IN THE LAST FRAME"))).toBe(true); // the saver (and so the unload guard) knows it
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});

describe("r4 (Codex P2): no loaded draft is silently invisible", () => {
  const OLD = "88888888-8888-4888-8888-888888888888";
  const mount = async (notes: ReturnType<typeof note>[], drafts: unknown[], discard: (...a: unknown[]) => Promise<{ ok: boolean }>) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(ClinicalNotesSection, {
          clientId: C, sections: [section(notes)], addAction: noop, reviseAction: noop, drafts: drafts as never,
          draftActions: { scope: "p:s", save: (async () => ({ status: "ok", revision: 1, savedAt: "t", generation: G1 })) as never, discard: discard as never },
        } as never),
      ),
    );
    return { host, root };
  };
  const stored = (target: string, body: string) => ({ key: { clientId: C, kind: "consultation", target }, fields: { body }, revision: 3, savedAt: "t", generation: G2 });
  it("a revision draft whose note is outside the loaded window shows its text with Discard only; Discard ends it and clears the panel", async () => {
    const discard = vi.fn(async () => ({ ok: true }));
    const { host, root } = await mount([note(N1, null)], [stored(OLD, "OLDER NOTE DRAFT TEXT")], discard);
    const panel = host.querySelector('[data-testid="note-draft-orphan"]');
    expect(panel?.textContent).toContain("A draft for an older note was found");
    expect(panel?.textContent).toContain("OLDER NOTE DRAFT TEXT");
    expect(button(host, "Keep as new note")).toBeUndefined(); // moving text between notes is not offered
    await click(button(host, "Discard draft"));
    expect(discard).not.toHaveBeenCalled(); // asks first: this text can't be kept anywhere else
    expect(host.textContent).toContain("Discard this draft?");
    await click(button(host, "Discard"));
    expect(discard).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="note-draft-orphan"]')).toBeNull();
    await act(async () => root.unmount());
  });
  it("a failed Discard keeps the panel and the text", async () => {
    const { host, root } = await mount([note(N1, null)], [stored(OLD, "KEEP ME")], async () => ({ ok: false }));
    await click(button(host, "Discard draft"));
    expect(host.querySelector('[data-testid="note-draft-orphan"]')?.textContent).toContain("KEEP ME");
    await act(async () => root.unmount());
  });
  it("P2: a restored superseded-note draft discarded in its editor stays gone after Cancel: no panel, nothing to recreate it", async () => {
    const { latestDraft } = await import("@/lib/note-drafts/draft-registry");
    const notes = [note(N1, null), note(N2, N1)]; // N1 was revised by N2: its draft reopens in the editor
    const draft = { key: { clientId: C, kind: "consultation", target: N1 }, fields: { body: "ORIGINAL" }, revision: 2, savedAt: "t", generation: G1 };
    const { host, root } = await mount(notes, [draft], async () => ({ ok: true }));
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("ORIGINAL");
    await click(button(host, "Discard draft"));
    await click(button(host, "Discard"));
    await click(button(host, "Cancel"));
    expect(host.querySelector('[data-testid="note-draft-orphan"]')).toBeNull(); // the page-load list must not bring it back
    expect(host.textContent).not.toContain("ORIGINAL");
    expect(latestDraft(draft.key as never, null, "p:s")).toBeNull();
    await act(async () => root.unmount());
  });
  it("Discard from the older-note panel also ends this tab's registry entry: nothing of it is left", async () => {
    const { latestDraft } = await import("@/lib/note-drafts/draft-registry");
    const notes = [note(N1, null), note(N2, N1)];
    const draft = { key: { clientId: C, kind: "consultation", target: N1 }, fields: { body: "ORIGINAL" }, revision: 2, savedAt: "t", generation: G1 };
    const { host, root } = await mount(notes, [draft], async () => ({ ok: true }));
    await click(button(host, "Cancel")); // the editor made an entry; the panel now shows the registry's text
    expect(host.querySelector('[data-testid="note-draft-orphan"]')?.textContent).toContain("ORIGINAL");
    await click([...host.querySelectorAll('[data-testid="note-draft-orphan"] button')].find((x) => x.textContent?.trim() === "Discard draft"));
    await click(button(host, "Discard"));
    expect(host.querySelector('[data-testid="note-draft-orphan"]')).toBeNull();
    expect(latestDraft(draft.key as never, null, "p:s")).toBeNull();
    await act(async () => root.unmount());
  });
  it("one busy flag: while the older-note panel's Discard is out, Add note, its own Discard and the editor controls are all disabled; a failure unlocks", async () => {
    let answer!: (r: { ok: boolean }) => void;
    const { host, root } = await mount([note(N1, null)], [stored(OLD, "OLDER")], () => new Promise<{ ok: boolean }>((r) => (answer = r)));
    const panelDiscard = () => [...host.querySelectorAll('[data-testid="note-draft-orphan"] button')].find((x) => x.textContent?.trim() === "Discard draft") as HTMLButtonElement;
    expect((button(host, "Add note") as HTMLButtonElement).disabled).toBe(false);
    await click(panelDiscard());
    await click(button(host, "Discard")); // confirm
    expect((button(host, "Add note") as HTMLButtonElement).disabled).toBe(true);
    expect(panelDiscard().disabled).toBe(true);
    await act(async () => { answer({ ok: false }); });
    expect((button(host, "Add note") as HTMLButtonElement).disabled).toBe(false);
    expect(panelDiscard().disabled).toBe(false);
    await act(async () => root.unmount());
  });
  it("Cancel is disabled while the final Save is pending, so its completion cannot act on a reopened editor", async () => {
    let answer!: (r: unknown) => void;
    const addAction = vi.fn(() => new Promise<unknown>((r) => (answer = r)));
    const host2 = document.createElement("div");
    document.body.appendChild(host2);
    const root2 = createRoot(host2);
    await act(async () => root2.render(createElement(ClinicalNotesSection, { clientId: C, sections: [section([note(N1, null)])], addAction: addAction as never, reviseAction: noop, drafts: [{ key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "TEXT" }, revision: 1, savedAt: "t", generation: G1 }] as never, draftActions: { scope: "p:s", save: (async () => ({ status: "ok", revision: 2, savedAt: "t", generation: G1 })) as never, discard: (async () => ({ ok: true })) as never } } as never)));
    expect((button(host2, "Cancel") as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { host2.querySelector("form")!.requestSubmit(); });
    expect(addAction).toHaveBeenCalledTimes(1);
    expect((button(host2, "Cancel") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { answer({ ok: false, code: "error", error: "x" }); });
    expect((button(host2, "Cancel") as HTMLButtonElement).disabled).toBe(false); // an ERROR unlocks
    await act(async () => root2.unmount());
  });
  it("the pointer line follows the registry: no pointer once the latest note's draft is gone there", async () => {
    const fresh = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "FRESH" }, revision: 1, savedAt: "t", generation: G1 };
    const { host, root } = await mount([note(N1, null)], [fresh, stored(N1, "LATEST REVISION"), stored(OLD, "OLDER")], async () => ({ ok: true }));
    expect(host.querySelector('[data-testid="note-draft-latest-pointer"]')).not.toBeNull();
    const { acquireEntry } = await import("@/lib/note-drafts/draft-registry");
    const key = { clientId: C, kind: "consultation" as const, target: N1 };
    const entry = acquireEntry(key, null, { scope: "p:s", save: (async () => ({ status: "ok" })) as never, discard: (async () => ({ ok: true })) as never }, () => {});
    entry.saver.settle(); // the lifecycle ended in the Revise editor: nothing is held for this key any more
    await click([...host.querySelectorAll('[data-testid="note-draft-orphan"] button')].find((x) => x.textContent?.trim() === "Discard draft")); // discarding the older-note draft re-renders the card
    expect(host.querySelector('[data-testid="note-draft-latest-pointer"]')).toBeNull();
    await act(async () => root.unmount());
  });
  it("a saved revision draft of the latest note shows one pointer line while another form is open", async () => {
    const { host, root } = await mount([note(N1, null)], [stored(N1, "LATEST REVISION"), { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "FRESH" }, revision: 1, savedAt: "t", generation: G1 }], async () => ({ ok: true }));
    expect(host.querySelector('[data-testid="note-draft-latest-pointer"]')?.textContent).toBe("There's also a saved draft for the latest note — use Revise to open it.");
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("FRESH");
    await act(async () => root.unmount());
  });
  it("no pointer when that draft is the one open in the editor", async () => {
    const { host, root } = await mount([note(N1, null)], [stored(N1, "REVISING")], async () => ({ ok: true }));
    expect(host.querySelector('[data-testid="note-draft-latest-pointer"]')).toBeNull();
    await act(async () => root.unmount());
  });
  it("no panel when the draft's note is the one being revised (it opens in the editor)", async () => {
    const { host, root } = await mount([note(N1, null)], [stored(N1, "REVISING")], async () => ({ ok: true }));
    expect(host.querySelector('[data-testid="note-draft-orphan"]')).toBeNull();
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("REVISING");
    await act(async () => root.unmount());
  });
});

describe("r4 (Codex P2): Use theirs keeps EVERY local field recoverable", () => {
  it("the 'Your version' panel holds the local body, areas AND date after Use theirs adopts the other window's draft", async () => {
    vi.useFakeTimers();
    const theirs = { body: "THEIR BODY", areas: ["jaw"], occurred_at: "2026-01-02" };
    const save = vi.fn(async (_i: unknown) => ({ status: "conflict", revision: 4, fields: theirs, savedAt: "t", generation: G2 }));
    const stored = { key: { clientId: C, kind: "skin_hair_analysis", target: "new" }, fields: { body: "start" }, revision: 2, savedAt: "t", generation: G1 };
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(ClinicalNotesSection, {
          clientId: C, sections: [{ kind: "skin_hair_analysis", label: "Skin and hair", description: "d", placeholder: "p", notes: [], total: 0 } as never],
          addAction: noop, reviseAction: noop, drafts: [stored] as never,
          draftActions: { scope: "p:s", save: save as never, discard: (async () => ({ ok: true })) as never },
        }),
      ),
    );
    const setValue = async (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
      await act(async () => {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await setValue(host.querySelector("textarea") as HTMLTextAreaElement, "LOCAL BODY");
    await setValue(host.querySelector('input[placeholder="e.g. chin, upper lip"]') as HTMLInputElement, "chin, upper lip");
    await setValue(host.querySelector('input[type="date"]') as HTMLInputElement, "2026-03-04");
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); }); // the autosave meets the other window's draft: conflict
    await click(button(host, "Use theirs"));
    await click([...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Use theirs").pop());
    const panel = host.querySelector('[data-testid="note-draft-your-version"]');
    expect(panel?.textContent).toContain("LOCAL BODY");
    expect(host.querySelector('[data-testid="note-draft-your-version-areas"]')?.textContent).toContain("chin, upper lip");
    expect(host.querySelector('[data-testid="note-draft-your-version-date"]')?.textContent).toContain("2026-03-04");
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("THEIR BODY"); // theirs adopted
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});

describe("Codex P2 LaRJ: Use theirs applies a field the other window deliberately CLEARED", () => {
  it("an adopted draft with an empty date and no areas empties the date and areas here too; the final Save then SUBMITS the blank date (never the old local one)", async () => {
    vi.useFakeTimers();
    const sent: FormData[] = [];
    const addAction = vi.fn(async (fd: FormData) => { sent.push(fd); return { ok: false as const, code: "error" as const, error: "stop" }; });
    const theirs = { body: "THEIR BODY", areas: [] as string[], occurred_at: "" };
    const save = vi.fn(async () => ({ status: "conflict", revision: 4, fields: theirs, savedAt: "t", generation: G2 }));
    const stored = { key: { clientId: C, kind: "skin_hair_analysis", target: "new" }, fields: { body: "start" }, revision: 2, savedAt: "t", generation: G1 };
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(ClinicalNotesSection, {
          clientId: C, sections: [{ kind: "skin_hair_analysis", label: "Skin and hair", description: "d", placeholder: "p", notes: [], total: 0 } as never],
          addAction: addAction as never, reviseAction: noop, drafts: [stored] as never,
          draftActions: { scope: "p:s", save: save as never, discard: (async () => ({ ok: true })) as never },
        }),
      ),
    );
    const setValue = async (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
      await act(async () => {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await setValue(host.querySelector("textarea") as HTMLTextAreaElement, "LOCAL BODY");
    await setValue(host.querySelector('input[placeholder="e.g. chin, upper lip"]') as HTMLInputElement, "chin, upper lip");
    await setValue(host.querySelector('input[type="date"]') as HTMLInputElement, "2026-03-04");
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    await click(button(host, "Use theirs"));
    await click([...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Use theirs").pop());
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("THEIR BODY");
    expect((host.querySelector('input[type="date"]') as HTMLInputElement).value).toBe(""); // cleared over there, cleared here
    expect((host.querySelector('input[placeholder="e.g. chin, upper lip"]') as HTMLInputElement).value).toBe("");
    // The final Save carries what is on screen: a blank date (the server's add_client_clinical_note then records today via coalesce(p_occurred_at, now())),
    // and no areas; it never carries the old local date "2026-03-04" the person had typed before adopting the other window's version.
    await act(async () => { host.querySelector("form")!.requestSubmit(); });
    expect(addAction).toHaveBeenCalledTimes(1);
    expect(sent[0].get("occurred_at")).toBe("");
    expect(sent[0].get("areas")).toBe("[]");
    expect(sent[0].get("body")).toBe("THEIR BODY");
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});

describe("r4 (Codex P2): drafts that could not be loaded", () => {
  const props = (extra: Record<string, unknown>) => ({ clientId: C, sections: [section([note(N1, null)])], addAction: noop, reviseAction: noop, ...extra });
  it("Codex P2 LsZJ: with the notice on, Save is DISABLED and a submit sends nothing (a Save would clear a draft nobody could see); Reload is offered", async () => {
    vi.useFakeTimers();
    const addAction = vi.fn(async () => ({ ok: false as const, code: "error" as const, error: "x" }));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ClinicalNotesSection, props({ addAction, draftsUnavailable: true }) as never)));
    expect(host.querySelector('[data-testid="note-drafts-unavailable"]')?.textContent).toMatch(/reload this page before saving/);
    expect(button(host, "Reload page")).toBeTruthy();
    await click(button(host, "Add note") ?? [...host.querySelectorAll("button")].find((b) => /add/i.test(b.textContent ?? "")));
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "A new note");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect((host.querySelector('input[name="draft_generation"]') as HTMLInputElement).value).toBe(""); // no lifecycle begun
    const save = button(host, "Save note") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await act(async () => { host.querySelector("form")!.requestSubmit(); }); // Enter in a field submits without the button
    expect(addAction).not.toHaveBeenCalled();
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
  it("the Reload control reloads the page (the read is repeated on the server)", async () => {
    reloadPage.mockClear();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ClinicalNotesSection, props({ draftsUnavailable: true }) as never)));
    await click(button(host, "Reload page"));
    expect(reloadPage).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });
  it("Codex P2: Reload is immediate with nothing typed; with typed text it ASKS first, does not reload on Cancel, and reloads on confirm", async () => {
    reloadPage.mockClear();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ClinicalNotesSection, props({ draftsUnavailable: true }) as never)));
    await click(button(host, "Add note") ?? [...host.querySelectorAll("button")].find((b) => /add/i.test(b.textContent ?? "")));
    await click(button(host, "Reload page")); // editor open but empty
    expect(reloadPage).toHaveBeenCalledTimes(1);
    reloadPage.mockClear();
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "typed words");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.textContent).toMatch(/Copy any text you've typed/);
    await click(button(host, "Reload page"));
    expect(reloadPage).not.toHaveBeenCalled(); // it asked instead
    const inDialog = (t: string) => [...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent?.trim() === t);
    expect(document.body.textContent).toMatch(/Copy it first if you need to keep it/);
    await click(inDialog("Cancel"));
    expect(reloadPage).not.toHaveBeenCalled();
    await click(button(host, "Reload page"));
    await click(inDialog("Reload"));
    expect(reloadPage).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });
  it("a normal read afterwards restores Save (a re-read that succeeds ends the blocked state)", async () => {
    const addAction = vi.fn(async () => ({ ok: false as const, code: "error" as const, error: "x" }));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ClinicalNotesSection, props({ addAction, draftsUnavailable: false }) as never)));
    await click(button(host, "Add note") ?? [...host.querySelectorAll("button")].find((b) => /add/i.test(b.textContent ?? "")));
    expect((button(host, "Save note") as HTMLButtonElement).disabled).toBe(false);
    expect(button(host, "Reload page")).toBeUndefined();
    await act(async () => root.unmount());
  });
  it("a normal (empty) read shows no notice", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ClinicalNotesSection, props({ draftsUnavailable: false }) as never)));
    expect(host.querySelector('[data-testid="note-drafts-unavailable"]')).toBeNull();
    await act(async () => root.unmount());
  });
});

describe("r4 (Codex P2): the note editor is locked while its real Save is pending", () => {
  it("body, date and areas are read-only and the status actions disabled from submit until the answer; a late edit is not queued; an ERROR unlocks", async () => {
    vi.useFakeTimers();
    let answer!: (r: unknown) => void;
    const addAction = vi.fn(() => new Promise<unknown>((r) => (answer = r)));
    const draft = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "STORED DRAFT TEXT" }, revision: 2, savedAt: "t", generation: G1 };
    const save = vi.fn(async (_i: unknown) => ({ status: "ok", revision: 3, savedAt: "t", generation: G1 }));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(ClinicalNotesSection, {
          clientId: C, sections: [section([note(N1, null)])], addAction: addAction as never, reviseAction: noop,
          drafts: [draft] as never, draftActions: { scope: "p:s", save: save as never, discard: (async () => ({ ok: true })) as never },
        }),
      ),
    );
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { host.querySelector("form")!.requestSubmit(); });
    expect(addAction).toHaveBeenCalledTimes(1);
    expect(ta.readOnly).toBe(true);
    for (const el of host.querySelectorAll("input:not([type=hidden])")) if ((el as HTMLInputElement).type !== "submit") expect((el as HTMLInputElement).readOnly).toBe(true);
    expect((button(host, "Discard draft") as HTMLButtonElement | undefined)?.disabled ?? true).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "EDIT MADE AFTER SUBMIT");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(save.mock.calls.some((c) => JSON.stringify(c[0]).includes("EDIT MADE AFTER SUBMIT"))).toBe(false); // not taken into the draft
    await act(async () => { answer({ ok: false, code: "error", error: "x" }); }); // the Save FAILED
    expect((host.querySelector("textarea") as HTMLTextAreaElement).readOnly).toBe(false); // unlocked on error
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});
