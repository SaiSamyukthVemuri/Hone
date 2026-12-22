// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { createElement, act } from "react";
import { ChartingVisitDraftProvider } from "@/components/charting-visit-draft";
import { NextVisitNoteForm } from "@/app/(app)/clients/[id]/sessions/[sessionId]/NextVisitNoteForm";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Two people edit the same visit's next-visit note. The form sends the value
// it started from, so the server can refuse a save that would silently replace
// the other person's text, and it keeps the user's own text on a refusal.
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = host = null; });
async function mount(action: (fd: FormData) => Promise<unknown>, initialNote = "from the last visit") {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(createElement(ChartingVisitDraftProvider, null, createElement(NextVisitNoteForm, { sessionId: "s1", clientId: "c1", initialNote, action: action as never }))));
}
const ta = () => host!.querySelector<HTMLTextAreaElement>("textarea")!;
const type = (v: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta(), v);
  ta().dispatchEvent(new Event("input", { bubbles: true }));
});
const button = (re: RegExp) => Array.from(host!.querySelectorAll("button")).find((b) => re.test(b.textContent ?? ""));
const click = (re: RegExp) => act(async () => void button(re)!.click());
const expected = (action: ReturnType<typeof vi.fn>, i: number) => (action.mock.calls[i][0] as FormData).get("expected_next_session_note");
const stale = { ok: false, code: "stale", error: "Someone else changed this note.", latest: "their newer note" };

describe("next-visit note: two editors", () => {
  it("sends the note it started from as the expected value", async () => {
    const action = vi.fn(async () => ({ ok: true, cleared: false }));
    await mount(action);
    await type("mine");
    await click(/Save note/);
    expect(expected(action, 0)).toBe("from the last visit");
  });

  it("after its own save, the next save expects the text it just saved", async () => {
    const action = vi.fn(async () => ({ ok: true, cleared: false }));
    await mount(action);
    await type("first");
    await click(/Save note/);
    await type("second");
    await click(/Save note/);
    expect(expected(action, 1)).toBe("first");
  });

  it("a stale refusal keeps the user's text and says someone else changed it", async () => {
    await mount(vi.fn(async () => stale));
    await type("my careful note");
    await click(/Save note/);
    expect(ta().value).toBe("my careful note");
    expect(host!.querySelector("[role=alert]")?.textContent).toMatch(/someone else changed/i);
    expect(button(/Load latest/)).toBeTruthy();
  });

  it("a plain save after a refusal is refused again: the conflict needs an explicit choice", async () => {
    const action = vi.fn(async () => stale);
    await mount(action);
    await type("my careful note");
    await click(/Save note/);
    await click(/Save note/);
    expect(expected(action, 1)).toBe("from the last visit");
  });

  it("Load latest shows the newer note, keeps the user's text, and the next save replaces the newer note on purpose", async () => {
    const action = vi.fn().mockResolvedValueOnce(stale).mockResolvedValueOnce({ ok: true, cleared: false });
    await mount(action);
    await type("my careful note");
    await click(/Save note/);
    await click(/Load latest/);
    expect(ta().value).toBe("my careful note");
    expect(host!.textContent).toContain("their newer note");
    await click(/Save note/);
    const fd = action.mock.calls[1][0] as FormData;
    expect([fd.get("next_session_note"), fd.get("expected_next_session_note")]).toEqual(["my careful note", "their newer note"]);
  });
});
