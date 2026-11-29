// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// HON-130, Codex P2s on 87e92b688 / e3f32fe0b (one family: a card remounted while an operation of its key is out, or a view holding a stale copy of what the
// registry entry owns). The entry is the single owner of a draft lifecycle: its generation, its busy flag, and the result of a Save that finished.
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
const { ClinicalNotesSection } = await import("@/components/clinical-notes-section");
const { endIdentity, acquireEntry, publishSaved, subscribeSaved } = await import("@/lib/note-drafts/draft-registry");

const C = "33333333-3333-4333-8333-333333333333";
const N1 = "77777777-7777-4777-8777-777777777777"; // the OLDER note: not superseded, not the latest
const N2 = "88888888-8888-4888-8888-888888888888"; // the latest note
const NEW = "99999999-9999-4999-8999-999999999999";
const G1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const note = (id: string, occurred: string) => ({
  id, client_id: C, studio_id: "s", practitioner_id: "p", kind: "consultation", body: `body ${id}`, areas: [], occurred_at: occurred,
  created_at: occurred, supersedes_note_id: null, author_name: "P", is_superseded: false,
});
const NOTES = [note(N1, "2026-10-01T00:00:00Z"), note(N2, "2026-11-01T00:00:00Z")];
const section = (notes: unknown[]) => ({ kind: "consultation" as const, label: "Consultation", description: "d", placeholder: "p", notes, total: notes.length } as never);
const noop = async () => ({ ok: false as const, code: "error" as const, error: "x" });
const KEY = { clientId: C, kind: "consultation" as const, target: N1 };
const stored = { key: KEY, fields: { body: "OLDER TEXT" }, revision: 2, savedAt: "t", generation: G1 };

afterEach(() => endIdentity());

const click = async (el: Element | undefined | null) => { await act(async () => { (el as HTMLElement).click(); }); };
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const panelDiscard = (host: HTMLElement) => [...host.querySelectorAll('[data-testid="note-draft-orphan"] button')].find((x) => x.textContent?.trim() === "Discard draft") as HTMLButtonElement;
async function render(props: Record<string, unknown>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(ClinicalNotesSection, props as never)));
  return { host, root };
}

describe("the older-note panel's Discard is an operation of the key's registry entry", () => {
  it("Kyal: while it is out, an editor for that key mounted by a tab switch is read-only; it unlocks when the Discard ends", async () => {
    let answer!: (r: { ok: boolean }) => void;
    const discard = vi.fn(() => new Promise<{ ok: boolean }>((r) => (answer = r)));
    const props = { clientId: C, sections: [section(NOTES)], addAction: noop, reviseAction: noop, drafts: [stored], draftActions: { scope: "p:s", save: (async () => ({ status: "ok", revision: 3, savedAt: "t", generation: G1 })) as never, discard: discard as never } };
    const one = await render(props);
    await click(button(one.host, "Cancel")); // the reopened editor is cancelled: the panel is the way to the draft
    await click(panelDiscard(one.host));
    await click(button(one.host, "Discard")); // confirm: the request is out
    expect(discard).toHaveBeenCalledTimes(1);
    await act(async () => one.root.unmount()); // the person switches away from Treatment ...
    const two = await render(props); // ... and back: the page's draft reopens the editor
    const ta = two.host.querySelector("textarea") as HTMLTextAreaElement;
    expect(ta).toBeTruthy();
    expect(ta.readOnly).toBe(true); // the Discard is still out on the ENTRY, so nothing typed now can be queued for the settle to delete
    await act(async () => { answer({ ok: false }); });
    expect((two.host.querySelector("textarea") as HTMLTextAreaElement).readOnly).toBe(false);
    await act(async () => two.root.unmount());
  });
});

describe("the older-note panel discards the entry's CURRENT generation", () => {
  it("K00U: another tab ended G1 and this tab went on as a new lifecycle G2; the panel's Discard names G2, not the page-load G1", async () => {
    const discard = vi.fn<(...a: unknown[]) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
    const actions = { scope: "p:s", save: (async () => ({ status: "ok", revision: 3, savedAt: "t", generation: G1 })) as never, discard: discard as never };
    // This tab's entry: created from the page's draft (G1), whose lifecycle then ended elsewhere; typing here starts a new lifecycle with a new generation.
    const entry = acquireEntry(KEY, stored, actions, () => undefined);
    entry.saver.settle();
    entry.saver.change({ body: "NEWER TEXT HERE" });
    const g2 = entry.saver.currentGeneration();
    expect(g2).not.toBe(G1);
    const { host, root } = await render({ clientId: C, sections: [section(NOTES)], addAction: noop, reviseAction: noop, drafts: [stored], draftActions: actions });
    await click(button(host, "Cancel"));
    expect(host.querySelector('[data-testid="note-draft-orphan"]')?.textContent).toContain("NEWER TEXT HERE");
    await click(panelDiscard(host));
    await click(button(host, "Discard"));
    expect(discard).toHaveBeenCalledTimes(1);
    expect(discard.mock.calls[0][2]).toBe(g2);
    await act(async () => root.unmount());
  });
});

describe("a Save that finishes after the card was remounted reaches the replacement card", () => {
  it("K00T: the replacement shows the saved note and closes its editor, so no editor keeps the submitted text under a fresh generation", async () => {
    let answer!: (r: unknown) => void;
    const addAction = vi.fn(() => new Promise<unknown>((r) => (answer = r)));
    const props = { clientId: C, sections: [section(NOTES)], addAction: addAction as never, reviseAction: noop, drafts: [] as never, draftActions: { scope: "p:s", save: (async () => ({ status: "ok", revision: 1, savedAt: "t", generation: G1 })) as never, discard: (async () => ({ ok: true })) as never } };
    const set = (el: HTMLTextAreaElement, v: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); });
    const one = await render(props);
    await click(button(one.host, "Add note"));
    await set(one.host.querySelector("textarea") as HTMLTextAreaElement, "SUBMITTED TEXT");
    await act(async () => { one.host.querySelector("form")!.requestSubmit(); });
    await act(async () => one.root.unmount());
    const two = await render(props);
    await click(button(two.host, "Add note")); // locked while the Save is out
    expect((two.host.querySelector("textarea") as HTMLTextAreaElement).readOnly).toBe(true);
    await act(async () => { answer({ ok: true, note: { ...note(NEW, "2026-11-20T00:00:00Z"), body: "SAVED NOTE BODY" }, author_name: "P" }); });
    expect(two.host.textContent).toContain("SAVED NOTE BODY"); // the replacement card learned the result
    expect(two.host.querySelector("textarea")).toBeNull(); // and its editor is closed, not unlocked with the submitted text
    await act(async () => two.root.unmount());
  });
});

describe("the saved-note bus (Insurance P3s)", () => {
  const props = () => ({ clientId: C, sections: [section(NOTES)], addAction: noop, reviseAction: noop, drafts: [] as never, draftActions: { scope: "p:s", save: (async () => ({ status: "ok", revision: 1, savedAt: "t", generation: G1 })) as never, discard: (async () => ({ ok: true })) as never } });
  const saved = (clientId: string, kind: string, target: string, body: string) => ({ key: { clientId, kind, target } as never, note: { ...note(NEW, "2026-11-20T00:00:00Z"), body, client_id: clientId, kind }, authorName: "P" });
  it("a Save published for a different client or a different kind leaves the card unchanged", async () => {
    const { host, root } = await render(props());
    const before = host.textContent;
    await act(async () => { publishSaved("p:s", saved("44444444-4444-4444-8444-444444444444", "consultation", "new", "OTHER CLIENT BODY")); });
    await act(async () => { publishSaved("p:s", saved(C, "skin_hair_analysis", "new", "OTHER KIND BODY")); });
    expect(host.textContent).toBe(before);
    expect(host.textContent).not.toContain("OTHER CLIENT BODY");
    expect(host.textContent).not.toContain("OTHER KIND BODY");
    await act(async () => root.unmount());
  });
  it("an open Add editor stays open, with its text, when a revision of ANOTHER note is saved; the saved note joins the list", async () => {
    const { host, root } = await render(props());
    await click(button(host, "Add note"));
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "MY UNSENT ADD TEXT"); ta.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { publishSaved("p:s", saved(C, "consultation", N1, "REVISION OF N1")); });
    expect(host.textContent).toContain("REVISION OF N1");
    const still = host.querySelector("textarea") as HTMLTextAreaElement;
    expect(still).toBeTruthy();
    expect(still.value).toBe("MY UNSENT ADD TEXT");
    await act(async () => root.unmount());
  });
  it("a listener that throws does not stop the others from receiving the saved note", () => {
    const got: string[] = [];
    const offA = subscribeSaved("p:s", C, "consultation", () => { throw new Error("broken card"); });
    const offB = subscribeSaved("p:s", C, "consultation", (e) => { got.push(String(e.authorName)); });
    expect(() => publishSaved("p:s", saved(C, "consultation", "new", "X"))).not.toThrow();
    expect(got).toEqual(["P"]);
    offA();
    offB();
  });
});
