// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { createElement, act } from "react";
import { SessionPerformerLine } from "@/components/session-performer-line";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The displayed performer falls back to the practitioner who opened the visit,
// but the stale check compares against the stored column. The baseline sent to
// the server must be the stored value (null here), or every change is refused.
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = host = null; });

describe("who performed the visit: the stale-check baseline", () => {
  it("sends the stored performer (none), not the displayed fallback", async () => {
    const action = vi.fn<(fd: FormData) => Promise<{ ok: true }>>(async () => ({ ok: true }));
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root!.render(createElement(SessionPerformerLine, {
      sessionId: "s1",
      clientId: "c1",
      practitioners: [{ id: "creator", display_name: "Creator", email: "c@example.test" }, { id: "other", display_name: "Other", email: "o@example.test" }] as never,
      initialPerformerId: "creator",
      storedPerformerId: null,
      updatePerformerAction: action,
    } as never)));
    const edit = Array.from(host.querySelectorAll("button")).find((b) => /change|edit/i.test(b.textContent ?? ""));
    await act(async () => void edit!.click());
    const select = host.querySelector("select")!;
    await act(async () => {
      select.value = "other";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const fd = action.mock.calls[0][0];
    expect([fd.get("performer_id"), fd.get("expected_performer_id")]).toEqual(["other", ""]);
  });
});
