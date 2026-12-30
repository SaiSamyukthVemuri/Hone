// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SavedPassFinding } from "@/app/(app)/clients/[id]/sessions/[sessionId]/saved-pass-finding";
import { RecordedCard } from "@/app/(app)/clients/[id]/sessions/[sessionId]/recorded-card";
import { saved } from "./charting-v11-batch-e.fixture";

const remove = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/remove-pass-finding-action", () => ({
  removePassFindingAction: remove,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
const target = {
  blockId: "b2", entryId: "e2", clientId: "c1", sessionId: "s1",
  expectedUpdatedAt: "2026-12-29T11:00:00Z", finding: "Custom: Example",
};
const closeOthers = vi.fn();
const opener = () => host.querySelector<HTMLButtonElement>('[aria-label="Remove Custom: Example from pass 2"]')!;
const dialog = () => document.querySelector('[role="alertdialog"]');
const button = (label: string) => [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === label)!;
const click = async (control: HTMLButtonElement) => { await act(async () => control.click()); };
async function show() {
  const entries = ["e1", "e2"].map((id) => ({
    id, session_id: "s1", block_id: "b2", mode: "blend", observation_chips: ["Intense redness", target.finding],
    area: null, areas: null, comments: "No swelling.", deleted_at: null,
  }));
  closeOthers.mockReturnValue(true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(h(RecordedCard, {
    block: { ...saved, id: "b2", updated_at: target.expectedUpdatedAt, electrolysis_entries: entries },
    entries, title: { text: "Chin", placeholder: false }, probeLine: null, disabledInSettings: false,
    native: null, unitName: null, sources: [], onEdit: vi.fn(), onAddPass: vi.fn(), onReuse: vi.fn(),
    removePass: () => null, removeArea: null, record: null,
    passFinding: (e: { id: string }, passNumber: number, finding: string) => h(SavedPassFinding, {
      key: e.id, target: { ...target, entryId: e.id, finding }, passNumber, closeOthers,
    }),
  } as never)));
}
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  vi.resetAllMocks();
});

describe("a saved custom chip on an additional pass", () => {
  it("uses the chosen pass, never dismisses a dirty editor and cancels without writing", async () => {
    await show();
    expect(host.querySelectorAll("button[aria-label^='Remove Custom:']")).toHaveLength(1);
    expect(host.querySelector("button[aria-label*='Intense redness']")).toBeNull();
    closeOthers.mockReturnValueOnce(false);
    await click(opener());
    expect(dialog()).toBeNull();
    await click(opener());
    expect(dialog()?.textContent).toContain("pass 2");
    await click(button("Cancel"));
    expect(remove).not.toHaveBeenCalled();
  });

  it("confirms one write even on a double tap and preserves the note", async () => {
    await show();
    remove.mockResolvedValue({ ok: true });
    await click(opener());
    const confirm = button("Save removal");
    await act(async () => { confirm.click(); confirm.click(); });
    expect(remove).toHaveBeenCalledExactlyOnceWith(target);
    expect(host.textContent).toContain("No swelling.");
  });

  it("does not claim success or offer a blind retry when the reply is lost", async () => {
    await show();
    remove.mockRejectedValue(new Error("network"));
    await click(opener());
    await click(button("Save removal"));
    expect(dialog()?.textContent).toContain("Reload");
    expect(dialog()?.textContent).not.toContain("Save removal");
    expect(remove).toHaveBeenCalledExactlyOnceWith(target);
  });
});
