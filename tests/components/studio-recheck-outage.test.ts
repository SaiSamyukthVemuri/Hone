// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PageStudioGuard } from "@/components/page-studio-guard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const A = "11111111-1111-4111-8111-111111111111";

it("a failed studio check stops after one attempt and a later save can ask again", async () => {
  const request = () => window.fetch("/staff", { method: "POST", headers: { "Next-Action": "save" } });
  const check = vi.fn(async () => ({ switched: true, studioName: "Studio B" }));
  check.mockImplementationOnce(async () => {
    await request();
    throw new Error("Status unavailable");
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
  vi.stubGlobal("BroadcastChannel", undefined);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PageStudioGuard, {
      studioId: A, studioName: "Studio A", checkOnReturn: false, checkAction: check, switchBackAction: vi.fn(),
    })));
    await act(async () => { await request(); });
    expect(check).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    await act(async () => { await request(); });
    expect(check).toHaveBeenCalledTimes(2);
    expect(check).toHaveBeenLastCalledWith(A);
    expect(host.querySelector('[role="alertdialog"]')?.textContent).toContain("Studio B");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
