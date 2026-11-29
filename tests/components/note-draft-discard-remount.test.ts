// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// HON-130, Codex P2 LHjD: a Discard that succeeds after the card was remounted (a tab switch) must reset EVERY mounted view of that key, not only the
// component that started it. The registry publishes "discarded" per (scope, client, kind); the notes editor and the budget card both listen.
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
const { ClinicalNotesSection } = await import("@/components/clinical-notes-section");
const { ClientBudgetCard } = await import("@/components/client-budget-card");
const { endIdentity } = await import("@/lib/note-drafts/draft-registry");

const C = "33333333-3333-4333-8333-333333333333";
const N1 = "77777777-7777-4777-8777-777777777777";
const G1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
afterEach(() => endIdentity());

const click = async (el: Element | undefined | null) => { await act(async () => { (el as HTMLElement).click(); }); };
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
async function render(el: unknown) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(el as never));
  return { host, root };
}
const save = (async () => ({ status: "ok", revision: 3, savedAt: "t", generation: G1 })) as never;

describe("a successful Discard resets the replacement view of the key", () => {
  it("notes: the editor mounted after a tab switch, locked while the Discard was out, is emptied when it succeeds", async () => {
    let answer!: (r: { ok: boolean }) => void;
    const discard = (() => new Promise<{ ok: boolean }>((r) => (answer = r))) as never;
    const note = { id: N1, client_id: C, studio_id: "s", practitioner_id: "p", kind: "consultation", body: "b", areas: [], occurred_at: "2026-11-01T00:00:00Z", created_at: "2026-11-01T00:00:00Z", supersedes_note_id: null, author_name: "P", is_superseded: false };
    const draft = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "TEXT TO BE DISCARDED" }, revision: 2, savedAt: "t", generation: G1 };
    const props = { clientId: C, sections: [{ kind: "consultation", label: "Consultation", description: "d", placeholder: "p", notes: [note], total: 1 }], addAction: (async () => ({ ok: false, code: "error", error: "x" })) as never, reviseAction: (async () => ({ ok: false, code: "error", error: "x" })) as never, drafts: [draft], draftActions: { scope: "p:s", save, discard } };
    const one = await render(createElement(ClinicalNotesSection, props as never));
    await click(button(one.host, "Discard draft"));
    await act(async () => one.root.unmount());
    const two = await render(createElement(ClinicalNotesSection, props as never));
    const ta = () => two.host.querySelector("textarea") as HTMLTextAreaElement;
    expect(ta().value).toBe("TEXT TO BE DISCARDED");
    expect(ta().readOnly).toBe(true);
    await act(async () => { answer({ ok: true }); });
    expect(ta().readOnly).toBe(false);
    expect(ta().value).toBe(""); // the discarded text is gone from the replacement editor too
    await act(async () => two.root.unmount());
  });

  it("budget: the card mounted after a tab switch is reset (notes and level) when the Discard succeeds", async () => {
    let answer!: (r: { ok: boolean }) => void;
    const discard = (() => new Promise<{ ok: boolean }>((r) => (answer = r))) as never;
    const stored = { key: { clientId: C, kind: "budget", target: "current" }, fields: { budget_level: "somewhat_limited", budget_notes: "BUDGET TEXT TO DISCARD" }, revision: 2, savedAt: "t", generation: G1 };
    const props = { clientId: C, initial: { budgetLevel: null, budgetNotes: "" }, action: (async () => ({ ok: true as const })) as never, draft: stored as never, draftActions: { scope: "p:s", save, discard } };
    const one = await render(createElement(ClientBudgetCard, props as never));
    await click(button(one.host, "Discard draft"));
    await act(async () => one.root.unmount());
    const two = await render(createElement(ClientBudgetCard, props as never));
    const ta = () => two.host.querySelector("textarea") as HTMLTextAreaElement;
    expect(ta().value).toBe("BUDGET TEXT TO DISCARD");
    await act(async () => { answer({ ok: true }); });
    expect(ta().value).toBe("");
    expect(two.host.querySelector('[aria-pressed="true"]')).toBeNull(); // no level chip is left selected
    await act(async () => two.root.unmount());
  });

  it("a REFUSED Discard leaves the replacement editor's text exactly as it was, and unlocked", async () => {
    let answer!: (r: { ok: boolean }) => void;
    const discard = (() => new Promise<{ ok: boolean }>((r) => (answer = r))) as never;
    const note = { id: N1, client_id: C, studio_id: "s", practitioner_id: "p", kind: "consultation", body: "b", areas: [], occurred_at: "2026-11-01T00:00:00Z", created_at: "2026-11-01T00:00:00Z", supersedes_note_id: null, author_name: "P", is_superseded: false };
    const draft = { key: { clientId: C, kind: "consultation", target: "new" }, fields: { body: "KEEP THIS TEXT" }, revision: 2, savedAt: "t", generation: G1 };
    const props = { clientId: C, sections: [{ kind: "consultation", label: "Consultation", description: "d", placeholder: "p", notes: [note], total: 1 }], addAction: (async () => ({ ok: false, code: "error", error: "x" })) as never, reviseAction: (async () => ({ ok: false, code: "error", error: "x" })) as never, drafts: [draft], draftActions: { scope: "p:s", save, discard } };
    const one = await render(createElement(ClinicalNotesSection, props as never));
    await click(button(one.host, "Discard draft"));
    await act(async () => one.root.unmount());
    const two = await render(createElement(ClinicalNotesSection, props as never));
    const ta = () => two.host.querySelector("textarea") as HTMLTextAreaElement;
    expect(ta().readOnly).toBe(true);
    await act(async () => { answer({ ok: false }); }); // the server refused
    expect(ta().value).toBe("KEEP THIS TEXT");
    expect(ta().readOnly).toBe(false);
    await act(async () => two.root.unmount());
  });

  it("a Discard of the OLDER note's key (panel) leaves an open Add editor, and what is typed in it, untouched", async () => {
    const N2 = "88888888-8888-4888-8888-888888888888";
    const mk = (id: string, occurred: string) => ({ id, client_id: C, studio_id: "s", practitioner_id: "p", kind: "consultation", body: `body ${id}`, areas: [], occurred_at: occurred, created_at: occurred, supersedes_note_id: null, author_name: "P", is_superseded: false });
    const discard = vi.fn(async () => ({ ok: true })) as never;
    const older = { key: { clientId: C, kind: "consultation", target: N1 }, fields: { body: "OLDER NOTE DRAFT" }, revision: 2, savedAt: "t", generation: G1 };
    const props = { clientId: C, sections: [{ kind: "consultation", label: "Consultation", description: "d", placeholder: "p", notes: [mk(N1, "2026-10-01T00:00:00Z"), mk(N2, "2026-11-01T00:00:00Z")], total: 2 }], addAction: (async () => ({ ok: false, code: "error", error: "x" })) as never, reviseAction: (async () => ({ ok: false, code: "error", error: "x" })) as never, drafts: [older], draftActions: { scope: "p:s", save, discard } };
    const { host, root } = await render(createElement(ClinicalNotesSection, props as never));
    await click(button(host, "Cancel")); // the reopened older-note editor is cancelled; its draft shows in the panel
    await click(button(host, "Add note"));
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "MY ADD TEXT"); ta.dispatchEvent(new Event("input", { bubbles: true })); });
    const panelDiscard = [...host.querySelectorAll('[data-testid="note-draft-orphan"] button')].find((x) => x.textContent?.trim() === "Discard draft");
    await click(panelDiscard);
    await click(button(host, "Discard"));
    expect(discard).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="note-draft-orphan"]')).toBeNull(); // the older note's draft is gone
    const still = host.querySelector("textarea") as HTMLTextAreaElement;
    expect(still.value).toBe("MY ADD TEXT"); // the Add editor was not reset by the other key's Discard
    await act(async () => root.unmount());
  });
});
