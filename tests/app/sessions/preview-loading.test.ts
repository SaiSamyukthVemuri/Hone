// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CopyPreviousAreasPanel } from "@/app/(app)/clients/[id]/sessions/[sessionId]/CopyPreviousAreasPanel";

const { read, commit, load } = vi.hoisted(() => ({ read: vi.fn(), commit: vi.fn(), load: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/whole-session-copy-actions", () => ({
  getWholeSessionCopySourceAction: read,
  commitWholeSessionCopyAction: commit,
}));
vi.mock("@/components/copy-draft-card", async (importOriginal) => {
  load();
  return importOriginal();
});

it("prefetches only the editor and waits for a click before reading the previous visit", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  read.mockResolvedValue({
    ok: true, eligible: true, sourceSessionId: "previous", sourceFingerprint: "fingerprint",
    source: [{ blockId: "area", areas: [{ area: "Chin", laterality: "left" }],
      block: { mode: "blend" }, firstEntry: null, probe: {} }],
  });
  await act(async () => root.render(createElement(CopyPreviousAreasPanel, { clientId: "client", sessionId: "today" })));
  const preview = host.querySelector<HTMLButtonElement>('[data-testid="copy-previous-preview"]')!;
  expect(load).not.toHaveBeenCalled();
  preview.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await vi.dynamicImportSettled();
  expect(load).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
  await act(async () => { preview.click(); await vi.dynamicImportSettled(); });
  expect(read).toHaveBeenCalledExactlyOnceWith({ clientId: "client", sessionId: "today" });
  expect(host.textContent).toContain("Chin");
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="copy-previous-cancel"]')!.click());
  expect(host.textContent).not.toContain("Chin");
  expect(commit).not.toHaveBeenCalled();
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
