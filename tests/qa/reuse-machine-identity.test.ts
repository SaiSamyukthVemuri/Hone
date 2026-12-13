// @vitest-environment jsdom
// H-PR-01 (PR #2248): "Reuse for another area" says "Reusing settings from X"
// but starts the new block with no machine selected, even when X was charted on
// a machine. Saving then creates the new area's block with machineIdentity null.
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
import { createElement as h, act } from "react";
import { createRoot } from "react-dom/client";
import { ChartingViewContext } from "@/components/charting-view-context";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import { ChartRailProvider } from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-rail";
import { FocusActionRow } from "@/app/(app)/clients/[id]/sessions/[sessionId]/FocusActionRow";
import { saved } from "../components/charting-v11-batch-e.fixture";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

async function reuseFrom(block: typeof saved) {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const tree = h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } } as never,
    h(ChartRailProvider, null,
      h(FocusActionRow as never, { copy: null, previous: null, reuseBlockId: block.id, canAdd: true } as never),
      h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [block], orphanEntries: [] } as never)));
  await act(async () => root.render(tree));
  const btn = Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Reuse for another area")!;
  await act(async () => btn.click());
  const out = {
    reusing: (el.textContent ?? "").includes("Reusing settings from"),
    machineCarried: el.querySelector('[data-testid="new-view-hint-machine"]') !== null,
  };
  await act(async () => root.unmount());
  return out;
}

describe("H-PR-01: Reuse for another area keeps the source block's machine", () => {
  it("control: a block charted with no machine reuses with no machine", async () => {
    expect(await reuseFrom(saved)).toEqual({ reusing: true, machineCarried: false });
  });
  it("a block charted on a saved machine profile carries that machine", async () => {
    expect(await reuseFrom({ ...saved, machine_profile_id: "11111111-1111-4111-8111-111111111111" } as typeof saved))
      .toEqual({ reusing: true, machineCarried: true });
  });
  it("a block charted on a native machine carries that machine", async () => {
    expect(await reuseFrom({ ...saved, studio_machine_id: "22222222-2222-4222-8222-222222222222", machine_mode_key: "thermolysis" } as typeof saved))
      .toEqual({ reusing: true, machineCarried: true });
  });
});
