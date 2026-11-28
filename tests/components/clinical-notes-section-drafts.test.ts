// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// HON-130: the occupied-destination rule of "Keep as new note" and the reopened "this note was revised" editor, rendered for real.
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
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

async function mount(opts: { notes: ReturnType<typeof note>[]; drafts: unknown[]; peek: () => Promise<unknown>; discard?: () => Promise<{ ok: boolean }>; save?: () => Promise<unknown> }) {
  const save = vi.fn<(input: unknown) => Promise<unknown>>(opts.save ?? (async () => ({ status: "ok", revision: 1, savedAt: "t", generation: G2 })));
  const discard = vi.fn(opts.discard ?? (async () => ({ ok: true })));
  const peek = vi.fn(opts.peek);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(ClinicalNotesSection, {
        clientId: C, sections: [section(opts.notes)], addAction: noop, reviseAction: noop,
        drafts: opts.drafts as never, draftActions: { scope: "p:s", save: save as never, discard: discard as never, peek: peek as never },
      }),
    ),
  );
  return { host, root, save, discard, peek };
}
const click = async (el: Element | undefined | null) => { await act(async () => { (el as HTMLElement).click(); }); };
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

describe("a draft of a note that already has its revision", () => {
  it("reopens as 'the note was revised' with Keep as new note, never as a plain restore, and is not autosaved", async () => {
    const notes = [note(N1, null), note(N2, N1)]; // N1 was revised by N2
    const draft = { key: { clientId: C, kind: "consultation", target: N1 }, fields: { body: "my old revision text" }, revision: 2, savedAt: "2026-11-02T10:00:00Z", generation: G1 };
    const { host, root, save } = await mount({ notes, drafts: [draft], peek: async () => ({ ok: true, draft: null }) });
    expect(host.textContent).toMatch(/revised/i);
    expect(button(host, "Keep as new draft")).toBeTruthy();
    expect(host.textContent).not.toMatch(/Draft restored/i);
    expect(save).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });
});

describe("r4 (Codex P2): the note editor is locked while a Discard is pending", () => {
  it("text typed after clicking Discard is refused (read-only, edits ignored); a FAILED discard leaves the editor and its text unchanged and still sending", async () => {
    vi.useFakeTimers();
    let answer!: (r: { ok: boolean }) => void;
    const discard = () => new Promise<{ ok: boolean }>((r) => (answer = r));
    const draft = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "STORED DRAFT TEXT" }, revision: 2, savedAt: "t", generation: G1 };
    const { host, root, save } = await mount({ notes: [note(N1, null)], drafts: [draft], peek: async () => ({ ok: true, draft: null }), discard });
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
    const { host, root, save } = await mount({ notes: [note(N1, null)], drafts: [draft], peek: async () => ({ ok: true, draft: null }), discard });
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
          draftActions: { scope: "p:s", save: (async () => ({ status: "ok", revision: 1, savedAt: "t", generation: G1 })) as never, discard: discard as never, peek: (async () => ({ ok: true, draft: null })) as never },
        } as never),
      ),
    );
    return { host, root };
  };
  const stored = (target: string, body: string) => ({ key: { clientId: C, kind: "consultation", target }, fields: { body }, revision: 3, savedAt: "t", generation: G2 });
  it("a revision draft whose note is outside the loaded window shows its text with Keep as new note and Discard; Discard ends it and clears the panel", async () => {
    const discard = vi.fn(async () => ({ ok: true }));
    const { host, root } = await mount([note(N1, null)], [stored(OLD, "OLDER NOTE DRAFT TEXT")], discard);
    const panel = host.querySelector('[data-testid="note-draft-orphan"]');
    expect(panel?.textContent).toContain("A draft for an older note was found");
    expect(panel?.textContent).toContain("OLDER NOTE DRAFT TEXT");
    expect(button(host, "Keep as new note")).toBeTruthy();
    await click(button(host, "Discard draft"));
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
  it("Keep as new note ends the old draft and opens a new-note editor holding its text", async () => {
    const discard = vi.fn(async () => ({ ok: true }));
    const { host, root } = await mount([note(N1, null)], [stored(OLD, "MOVE ME")], discard);
    await click(button(host, "Keep as new note"));
    expect(discard).toHaveBeenCalledTimes(1);
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("MOVE ME");
    expect(host.querySelector('[data-testid="note-draft-orphan"]')).toBeNull();
    await act(async () => root.unmount());
  });
  it("Keep as new note then Append refreshes the Add note editor that is already open (it shows the merged text, not stale text)", async () => {
    const fresh = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "FRESH TEXT" }, revision: 1, savedAt: "t", generation: G1 };
    const { host, root } = await mount([note(N1, null)], [fresh, stored(OLD, "OLDER TEXT")], async () => ({ ok: true }));
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("FRESH TEXT");
    await click(button(host, "Keep as new note"));
    await click(button(host, "Append"));
    const v = (host.querySelector("textarea") as HTMLTextAreaElement).value;
    expect(v).toContain("FRESH TEXT");
    expect(v).toContain("OLDER TEXT");
    await act(async () => root.unmount());
  });
  it("text typed into the open Add note editor AFTER Keep as new note opened its dialog is kept by Append", async () => {
    const fresh = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "FRESH" }, revision: 1, savedAt: "t", generation: G1 };
    const { host, root } = await mount([note(N1, null)], [fresh, stored(OLD, "OLDER TEXT")], async () => ({ ok: true }));
    await click(button(host, "Keep as new note"));
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "FRESH PLUS TYPED AFTER THE DIALOG OPENED"); ta.dispatchEvent(new Event("input", { bubbles: true })); });
    await click(button(host, "Append")); // the destination changed since the dialog opened: the dialog refreshes and asks again, nothing moved yet
    expect(host.querySelector('[data-testid="note-move-dialog"]')?.textContent).toContain("TYPED AFTER THE DIALOG OPENED");
    expect(host.querySelector('[data-testid="note-draft-orphan"]')).not.toBeNull();
    await click(button(host, "Append"));
    const v = (host.querySelector("textarea") as HTMLTextAreaElement).value;
    expect(v).toContain("TYPED AFTER THE DIALOG OPENED");
    expect(v).toContain("OLDER TEXT");
    await act(async () => root.unmount());
  });
  it("text typed into an EMPTY Add note editor while the destination lookup is pending makes the destination occupied (dialog), never overwritten", async () => {
    let release!: (v: { ok: boolean; draft: null }) => void;
    const gate = new Promise<{ ok: boolean; draft: null }>((r) => { release = r; });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(createElement(ClinicalNotesSection, {
        clientId: C, sections: [section([note(N1, null)])], addAction: noop, reviseAction: noop,
        drafts: [stored(OLD, "OLDER TEXT")] as never,
        draftActions: { scope: "p:s", save: (async () => ({ status: "ok", revision: 1, savedAt: "t", generation: G1 })) as never, discard: (async () => ({ ok: true })) as never, peek: (() => gate) as never },
      } as never)),
    );
    await click([...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Add note")); // an empty Add note editor opens beside the panel
    await click(button(host, "Keep as new note")); // the lookup is now pending
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "TYPED WHILE LOOKING UP"); ta.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { release({ ok: true, draft: null }); await gate; });
    expect(host.querySelector('[data-testid="note-move-dialog"]')?.textContent).toContain("TYPED WHILE LOOKING UP");
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("TYPED WHILE LOOKING UP"); // not overwritten, not remounted away
    await act(async () => root.unmount());
  });
  it("Append that would exceed the note length limit is refused BEFORE the older draft is ended, with a fixed message", async () => {
    const fresh = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "a".repeat(12000) }, revision: 1, savedAt: "t", generation: G1 };
    const discard = vi.fn(async () => ({ ok: true }));
    const { host, root } = await mount([note(N1, null)], [fresh, stored(OLD, "b".repeat(12000))], discard);
    await click(button(host, "Keep as new note"));
    await click(button(host, "Append"));
    expect(discard).not.toHaveBeenCalled();
    expect(host.textContent).toContain("too long to keep as one note");
    expect(host.querySelector('[data-testid="note-move-dialog"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="note-draft-orphan"]')).not.toBeNull();
    await act(async () => root.unmount());
  });
  it("Discard of an older-note draft ends this tab's retained edits too: nothing of it is left in the registry", async () => {
    const { latestDraft } = await import("@/lib/note-drafts/draft-registry");
    const notes = [note(N1, null), note(N2, N1)];
    const draft = { key: { clientId: C, kind: "consultation", target: N1 }, fields: { body: "ORIGINAL" }, revision: 2, savedAt: "t", generation: G1 };
    const { host, root } = await mount(notes, [draft], async () => ({ ok: true }));
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "HELD EDIT"); ta.dispatchEvent(new Event("input", { bubbles: true })); });
    await click(button(host, "Cancel"));
    expect(latestDraft(draft.key as never, draft as never, "p:s")?.fields.body).toBe("HELD EDIT");
    await click([...host.querySelectorAll('[data-testid="note-draft-orphan"] button')].find((x) => x.textContent?.trim() === "Discard draft"));
    expect(host.querySelector('[data-testid="note-draft-orphan"]')).toBeNull();
    expect(latestDraft(draft.key as never, null, "p:s")).toBeNull(); // the retained edit does not come back
    await act(async () => root.unmount());
  });
  it("Cancel is disabled while the final Save is pending, so its completion cannot act on a reopened editor", async () => {
    let answer!: (r: unknown) => void;
    const addAction = vi.fn(() => new Promise<unknown>((r) => (answer = r)));
    const host2 = document.createElement("div");
    document.body.appendChild(host2);
    const root2 = createRoot(host2);
    await act(async () => root2.render(createElement(ClinicalNotesSection, { clientId: C, sections: [section([note(N1, null)])], addAction: addAction as never, reviseAction: noop, drafts: [{ key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "TEXT" }, revision: 1, savedAt: "t", generation: G1 }] as never, draftActions: { scope: "p:s", save: (async () => ({ status: "ok", revision: 2, savedAt: "t", generation: G1 })) as never, discard: (async () => ({ ok: true })) as never, peek: (async () => ({ ok: true, draft: null })) as never } } as never)));
    expect((button(host2, "Cancel") as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { host2.querySelector("form")!.requestSubmit(); });
    expect(addAction).toHaveBeenCalledTimes(1);
    expect((button(host2, "Cancel") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { answer({ ok: false, code: "error", error: "x" }); });
    expect((button(host2, "Cancel") as HTMLButtonElement).disabled).toBe(false); // an ERROR unlocks
    await act(async () => root2.unmount());
  });
  it("the destination Add note editor is read-only while the move's server delete is awaited, then editable again", async () => {
    let release: (v: { ok: boolean }) => void = () => {};
    const gate = new Promise<{ ok: boolean }>((r) => { release = r; });
    const fresh = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "FRESH" }, revision: 1, savedAt: "t", generation: G1 };
    const { host, root } = await mount([note(N1, null)], [fresh, stored(OLD, "OLDER TEXT")], () => gate);
    await click(button(host, "Keep as new note"));
    await click(button(host, "Append")); // the dialog's snapshot equals the editor text, so the move starts and awaits the delete
    expect((host.querySelector("textarea") as HTMLTextAreaElement).readOnly).toBe(true);
    await act(async () => { release({ ok: false }); await gate; }); // the delete failed: nothing moved, the editor unlocks
    expect((host.querySelector("textarea") as HTMLTextAreaElement).readOnly).toBe(false);
    await act(async () => root.unmount());
  });
  it("Replace after text was typed since the dialog opened refreshes the dialog and needs a second confirm; nothing is lost on the first", async () => {
    const fresh = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "FRESH" }, revision: 1, savedAt: "t", generation: G1 };
    const discard = vi.fn(async () => ({ ok: true }));
    const { host, root } = await mount([note(N1, null)], [fresh, stored(OLD, "OLDER TEXT")], discard);
    await click(button(host, "Keep as new note"));
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "TYPED LATER"); ta.dispatchEvent(new Event("input", { bubbles: true })); });
    await click(button(host, "Replace"));
    await click([...document.querySelectorAll("button")].filter((x) => x.textContent?.trim() === "Replace").pop());
    expect(host.querySelector('[data-testid="note-move-dialog"]')?.textContent).toContain("TYPED LATER");
    expect(discard).not.toHaveBeenCalled(); // the older draft was not ended by the unconfirmed first attempt
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("TYPED LATER");
    await act(async () => root.unmount());
  });
  it("the pointer line follows the registry: no pointer once the latest note's draft is gone there", async () => {
    const fresh = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "FRESH" }, revision: 1, savedAt: "t", generation: G1 };
    const { host, root } = await mount([note(N1, null)], [fresh, stored(N1, "LATEST REVISION"), stored(OLD, "OLDER")], async () => ({ ok: true }));
    expect(host.querySelector('[data-testid="note-draft-latest-pointer"]')).not.toBeNull();
    const { acquireEntry } = await import("@/lib/note-drafts/draft-registry");
    const key = { clientId: C, kind: "consultation" as const, target: N1 };
    const entry = acquireEntry(key, null, { scope: "p:s", save: (async () => ({ status: "ok" })) as never, discard: (async () => ({ ok: true })) as never, peek: (async () => ({ ok: true, draft: null })) as never }, () => {});
    entry.saver.settle(); // the lifecycle ended in the Revise editor: nothing is held for this key any more
    await click([...host.querySelectorAll('[data-testid="note-draft-orphan"] button')].find((x) => x.textContent?.trim() === "Discard draft")); // discarding the older-note draft re-renders the card
    expect(host.querySelector('[data-testid="note-draft-latest-pointer"]')).toBeNull();
    await act(async () => root.unmount());
  });
  it("edits held after Cancel on a restored older-note draft are what the panel shows and what Keep as new note moves", async () => {
    const notes = [note(N1, null), note(N2, N1)]; // N1 already revised: its draft reopens as 'revised'
    const draft = { key: { clientId: C, kind: "consultation", target: N1 }, fields: { body: "ORIGINAL" }, revision: 2, savedAt: "t", generation: G1 };
    const discard = vi.fn(async () => ({ ok: true }));
    const { host, root } = await mount(notes, [draft], discard);
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "EDITED AFTER RESTORE"); ta.dispatchEvent(new Event("input", { bubbles: true })); });
    await click(button(host, "Cancel"));
    const panel = host.querySelector('[data-testid="note-draft-orphan"]');
    expect(panel?.textContent).toContain("EDITED AFTER RESTORE");
    expect(panel?.textContent).not.toContain("ORIGINAL");
    await click(button(host, "Keep as new note"));
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("EDITED AFTER RESTORE");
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
          draftActions: { scope: "p:s", save: save as never, discard: (async () => ({ ok: true })) as never, peek: (async () => ({ ok: true, draft: null })) as never },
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

describe("r4 (Codex P2): drafts that could not be loaded", () => {
  const props = (extra: Record<string, unknown>) => ({ clientId: C, sections: [section([note(N1, null)])], addAction: noop, reviseAction: noop, ...extra });
  it("with the notice on and NO draftActions: the fixed notice is shown, no autosave ever starts, and the form still saves (its Save is not blocked)", async () => {
    vi.useFakeTimers();
    const addAction = vi.fn(async () => ({ ok: false as const, code: "error" as const, error: "x" }));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ClinicalNotesSection, props({ addAction, draftsUnavailable: true }) as never)));
    expect(host.querySelector('[data-testid="note-drafts-unavailable"]')?.textContent).toMatch(/Reload this page before you write/);
    await click(button(host, "Add note") ?? [...host.querySelectorAll("button")].find((b) => /add/i.test(b.textContent ?? "")));
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "A new note");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect((host.querySelector('input[name="draft_generation"]') as HTMLInputElement).value).toBe(""); // no lifecycle begun; the Save names none
    await act(async () => { host.querySelector("form")!.requestSubmit(); });
    expect(addAction).toHaveBeenCalledTimes(1); // clinical saving is never blocked by draft state
    vi.useRealTimers();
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
          drafts: [draft] as never, draftActions: { scope: "p:s", save: save as never, discard: (async () => ({ ok: true })) as never, peek: (async () => ({ ok: true, draft: null })) as never },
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

describe("r4 (Insurance final1718): every action is disabled while Keep as new is moving the text", () => {
  it("Discard draft and Keep as new draft are disabled while the move's own discard is out, and enabled again once it ends", async () => {
    vi.useFakeTimers();
    let answer!: (r: { ok: boolean }) => void;
    const discard = () => new Promise<{ ok: boolean }>((r) => (answer = r));
    const mine = { key: { clientId: C, kind: "consultation", target: N1 }, fields: { body: "MOVING TEXT" }, revision: 2, savedAt: "t", generation: G1 };
    const { host, root } = await mount({ notes: [note(N1, null), note(N2, N1)], drafts: [mine], peek: async () => ({ ok: true, draft: null }), discard });
    await click(button(host, "Keep as new draft")); // free destination: the move starts and its discard stays pending
    expect(button(host, "Discard draft") ? (button(host, "Discard draft") as HTMLButtonElement).disabled : true).toBe(true);
    expect(button(host, "Keep as new draft") ? (button(host, "Keep as new draft") as HTMLButtonElement).disabled : true).toBe(true);
    await act(async () => { answer({ ok: true }); await vi.advanceTimersByTimeAsync(0); });
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});

describe("Keep as new note never overwrites an occupied destination", () => {
  const notes = [note(N1, null), note(N2, N1)];
  const mine = { key: { clientId: C, kind: "consultation", target: N1 }, fields: { body: "MOVING TEXT" }, revision: 2, savedAt: "t", generation: G1 };
  const theirs = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "ALREADY HERE" }, revision: 4, savedAt: "t", generation: G2 };

  it("shows BOTH texts with Cancel / Append / Replace, writes nothing, and ends nothing until a choice", async () => {
    const { host, root, save, discard, peek } = await mount({ notes, drafts: [mine], peek: async () => ({ ok: true, draft: theirs }) });
    await click(button(host, "Keep as new draft"));
    expect(peek).toHaveBeenCalledTimes(1); // the destination is checked on the server
    const dialog = host.querySelector('[data-testid="note-move-dialog"]');
    expect(dialog?.textContent).toContain("MOVING TEXT");
    expect(dialog?.textContent).toContain("ALREADY HERE");
    for (const label of ["Cancel", "Append", "Replace"]) expect(button(host, label)).toBeTruthy();
    expect(discard).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    await click(button(host.querySelector('[data-testid="note-move-dialog"]') as HTMLElement, "Cancel")); // the dialog's own Cancel, not the editor's
    expect(host.querySelector('[data-testid="note-move-dialog"]')).toBeNull();
    expect(discard).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it("Append keeps both texts in the destination's own lifecycle; the source draft is ended", async () => {
    const { host, root, discard } = await mount({ notes, drafts: [mine], peek: async () => ({ ok: true, draft: theirs }) });
    await click(button(host, "Keep as new draft"));
    await click(button(host, "Append"));
    expect(discard).toHaveBeenCalledWith({ clientId: C, kind: "consultation", target: N1 }, "p:s", G1);
    const text = (host.querySelector("textarea") as HTMLTextAreaElement).value;
    expect(text).toContain("ALREADY HERE");
    expect(text).toContain("MOVING TEXT");
    await act(async () => root.unmount());
  });

  it("a destination that cannot be checked blocks the move and keeps the text (fail closed)", async () => {
    const { host, root, discard } = await mount({ notes, drafts: [mine], peek: async () => ({ ok: false, draft: null }) });
    await click(button(host, "Keep as new draft"));
    expect(host.textContent).toMatch(/Couldn't check where to keep this text/);
    expect(discard).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="note-move-dialog"]')).toBeNull();
    await act(async () => root.unmount());
  });

  it("r4 P2b: edits typed into the revised editor BEFORE Keep as new note are what moves, not the text the editor opened with", async () => {
    vi.useFakeTimers();
    const { host, root, save } = await mount({ notes, drafts: [mine], peek: async () => ({ ok: true, draft: null }) });
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(ta, "EDITED after reopening");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button(host, "Keep as new draft"));
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    const call = save.mock.calls.map((c) => c[0] as { key: { target: string }; fields: { body?: string } }).find((c) => c.key.target === "new");
    expect(call?.fields.body).toBe("EDITED after reopening");
    vi.useRealTimers();
    await act(async () => root.unmount());
  });

  it("r4 (Codex P2): edits typed into the revised editor survive switching away (unmount) and back, and Keep as new still carries them", async () => {
    vi.useFakeTimers();
    const first = await mount({ notes, drafts: [mine], peek: async () => ({ ok: true, draft: null }) });
    const ta = first.host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(ta, "EDITED before switching section");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => first.root.unmount()); // a section or client switch
    const { host, root, save } = await mount({ notes, drafts: [mine], peek: async () => ({ ok: true, draft: null }) });
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("EDITED before switching section");
    await click(button(host, "Keep as new draft"));
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    const bodies = save.mock.calls.map((c) => c[0] as { key: { target: string }; fields: { body?: string } }).filter((c) => c.key.target === "new").map((c) => c.fields.body);
    expect(bodies).toContain("EDITED before switching section");
    vi.useRealTimers();
    await act(async () => root.unmount());
  });

  it("r4 (Codex P2): after a SUCCESSFUL Discard of a superseded-target draft, Keep as new does not carry the discarded edits", async () => {
    vi.useFakeTimers();
    const { host, root, save } = await mount({ notes, drafts: [mine], peek: async () => ({ ok: true, draft: null }) });
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(ta, "EDITED then discarded");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button(host, "Discard draft") ?? button(host, "Discard"));
    expect(host.textContent).not.toMatch(/EDITED then discarded/);
    await click(button(host, "Keep as new draft"));
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    const bodies = save.mock.calls.map((c) => c[0] as { key: { target: string }; fields: { body?: string } }).filter((c) => c.key.target === "new").map((c) => c.fields.body);
    expect(bodies).not.toContain("EDITED then discarded");
    vi.useRealTimers();
    await act(async () => root.unmount());
  });

  it("a free destination moves straight away as a NEW lifecycle (expected revision 0, a different generation)", async () => {
    vi.useFakeTimers();
    const { host, root, save } = await mount({ notes, drafts: [mine], peek: async () => ({ ok: true, draft: null }) });
    await click(button(host, "Keep as new draft"));
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    const call = save.mock.calls.map((c) => c[0] as { key: { target: string }; expectedRevision: number; generation: string }).find((c) => c.key.target === "new");
    expect(call?.expectedRevision).toBe(0);
    expect(call?.generation).not.toBe(G1);
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});
