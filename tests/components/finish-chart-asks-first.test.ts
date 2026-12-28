// @vitest-environment jsdom
import { act, createElement as h, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
const push = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/records/actions", () => ({ markAftercareExplainedAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: () => undefined, replace: () => undefined }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
import { FinishChartButton } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
import { ChartingViewContext } from "@/components/charting-view-context";
import { ChartingVisitDraftProvider, useReportVisitDraft } from "@/components/charting-visit-draft";
import { ChartingVisitSaveProvider, useRegisterVisitSaver, type SaveOutcome } from "@/components/charting-visit-save";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const save = vi.fn(async (): Promise<SaveOutcome> => ({ status: "saved" }));
const done = vi.fn(async () => ({ ok: true as const }));
function Open({ id, unsaved }: { id: string; unsaved: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  useReportVisitDraft(id, { machine: null, draftAreas: [], unsaved, attention: false });
  useRegisterVisitSaver(id, "Section", el, save);
  return h("div", { ref: el });
}
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  vi.clearAllMocks();
});
async function mount(id: string, unsaved: boolean, view: "new" | "current" = "new") {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } },
    h(ChartingVisitDraftProvider, null, h(ChartingVisitSaveProvider, null,
      h(Open, { id, unsaved }),
      h(FinishChartButton, { view: view === "new" ? "new" : "classic", finish: { sessionId: "s1", doneHref: "/clients/c1", aftercareExplained: true, completion: { clientId: "c1", action: done } } }))))));
}
const press = (label: string) => act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!.click());
const question = () => document.querySelector('[data-testid="confirm-dialog"]');

describe("Finish chart with an open treatment", () => {
  it("asks before it saves an unsaved block, and Keep editing sends nothing", async () => {
    await mount("block:new", true);
    await press("Finish chart");
    expect(question()!.textContent).toContain("Save your open block?");
    expect(save).not.toHaveBeenCalled();
    await press("Keep editing");
    expect(save).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("saves and finishes only after a yes", async () => {
    await mount("block:new", true);
    await press("Finish chart");
    await press("Save & finish");
    expect(save, "a second press of the same hand does not answer").not.toHaveBeenCalled();
    await act(async () => { await new Promise((r) => setTimeout(r, 750)); });
    await press("Save & finish");
    expect(save).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledExactlyOnceWith("/clients/c1");
  });

  it("asks nothing when no treatment has unsaved changes, also when only the note for the next visit has", async () => {
    await mount("block:new", false);
    await press("Finish chart");
    expect(question()).toBeNull();
    expect(done).toHaveBeenCalledTimes(1);
    act(() => root!.unmount());
    document.body.innerHTML = "";
    await mount("next-visit-note", true);
    await press("Finish chart");
    expect(question()).toBeNull();
    expect(save).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledTimes(2);
  });

  it("Classic finishes as before", async () => {
    await mount("block:new", true, "current");
    await press("Finish chart");
    expect(question()).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
  });
});
