// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/care-actions", () => ({ saveCareProvidedAction: vi.fn() }));
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { CareProvided } from "@/components/care-provided";
import { ChartingVisitDraftProvider } from "@/components/charting-visit-draft";
import { registeredGuardCount } from "@/lib/sessions/use-unsaved-guard";
import type { CareSaveResult } from "@/app/(app)/clients/[id]/sessions/[sessionId]/care-actions";

type SaveFn = (fd: FormData) => Promise<CareSaveResult>;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const shortcuts = [{ id: S1, label: "Used HydraPlus post treatment" }, { id: S2, label: "Aloe applied" }];
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  vi.restoreAllMocks();
});

async function mount(props: { actions?: { id: string; shortcutId: string; label: string; recordedAt: string }[]; readOnly?: boolean; action?: ReturnType<typeof vi.fn<SaveFn>>; shortcuts?: typeof shortcuts } = {}) {
  const action = props.action ?? vi.fn<SaveFn>(async () => ({ ok: true }));
  if (!root) {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  }
  await act(async () =>
    root!.render(
      createElement(ChartingVisitDraftProvider, null,
        createElement(CareProvided, { sessionId: "s", clientId: "c", shortcuts: props.shortcuts ?? shortcuts, actions: props.actions ?? [], action, readOnly: props.readOnly })),
    ),
  );
  return action;
}
const q = (id: string) => host!.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
const sent = (action: ReturnType<typeof vi.fn<SaveFn>>) => {
  const fd = action.mock.calls[0][0] as FormData;
  return { seen: JSON.parse(fd.get("seen") as string), add: JSON.parse(fd.get("add") as string), remove: JSON.parse(fd.get("remove") as string) };
};

describe("Care provided: a shortcut stays a suggestion until Save", () => {
  it("opening the chart records nothing and preselects nothing", async () => {
    const action = await mount();
    expect(action).not.toHaveBeenCalled();
    expect(q("care-chip-Aloe applied")!.getAttribute("aria-pressed")).toBe("false");
    expect(q("care-chip-Aloe applied")!.textContent).toBe("+ Aloe applied");
    expect(q("care-not-saved")).toBeNull();
    expect(q("care-save")!.disabled).toBe(true);
  });

  it("selecting shows 'Not saved yet' and still records nothing; unselecting clears it", async () => {
    const action = await mount();
    await act(async () => q("care-chip-Aloe applied")!.click());
    expect(q("care-chip-Aloe applied")!.getAttribute("aria-pressed")).toBe("true");
    expect(q("care-not-saved")!.textContent).toBe("Not saved yet");
    expect(action).not.toHaveBeenCalled();
    await act(async () => q("care-chip-Aloe applied")!.click());
    expect(q("care-not-saved")).toBeNull();
    expect(action).not.toHaveBeenCalled();
  });

  it("Save sends exactly the explicit selection and the loaded set, once", async () => {
    const action = await mount({ actions: [{ id: A1, shortcutId: S1, label: "Used HydraPlus post treatment", recordedAt: "2026-12-18T14:00:00Z" }] });
    expect(q("care-chip-Used HydraPlus post treatment")).toBeNull();
    await act(async () => q("care-chip-Aloe applied")!.click());
    await act(async () => q("care-save")!.click());
    expect(action).toHaveBeenCalledTimes(1);
    expect(sent(action)).toEqual({ seen: [A1], add: [S2], remove: [] });
  });

  it("removing a recorded action needs a confirmation, and declining changes nothing", async () => {
    const action = await mount({ actions: [{ id: A1, shortcutId: S1, label: "Used HydraPlus post treatment", recordedAt: "2026-12-18T14:00:00Z" }] });
    await act(async () => q("care-remove-Used HydraPlus post treatment")!.click());
    expect(document.querySelector('[data-testid="confirm-dialog"]')).not.toBeNull();
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="confirm-dialog-cancel"]')!.click());
    expect(q("care-not-saved")).toBeNull();
    await act(async () => q("care-remove-Used HydraPlus post treatment")!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="confirm-dialog-confirm"]')!.click());
    await act(async () => q("care-save")!.click());
    expect(sent(action)).toEqual({ seen: [A1], add: [], remove: [A1] });
  });

  it("a stale chart shows the reload message and keeps the selection unsaved", async () => {
    const action = vi.fn<SaveFn>(async () => ({ ok: false, stale: true, error: "Care provided on this chart changed elsewhere. Reload, then select and save again." }));
    await mount({ action });
    await act(async () => q("care-chip-Aloe applied")!.click());
    await act(async () => q("care-save")!.click());
    expect(host!.querySelector('[role="alert"]')!.textContent).toMatch(/changed elsewhere/);
    expect(q("care-chip-Aloe applied")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("a read-only chart shows recorded care and offers nothing to select or save", async () => {
    await mount({ readOnly: true, actions: [{ id: A1, shortcutId: S1, label: "Used HydraPlus post treatment", recordedAt: "2026-12-18T14:00:00Z" }] });
    expect(q("care-recorded-Used HydraPlus post treatment")).not.toBeNull();
    expect(q("care-chip-Aloe applied")).toBeNull();
    expect(q("care-save")).toBeNull();
  });
});

describe("Codex on #2404: in-flight edits and retried saves", () => {
  it("the shortcut and removal controls are disabled while a save is in flight", async () => {
    let finish!: (r: CareSaveResult) => void;
    const action = vi.fn<SaveFn>(() => new Promise<CareSaveResult>((r) => (finish = r)));
    await mount({ action, actions: [{ id: A1, shortcutId: S1, label: "Used HydraPlus post treatment", recordedAt: "2026-12-18T14:00:00Z" }] });
    await act(async () => q("care-chip-Aloe applied")!.click());
    await act(async () => q("care-save")!.click());
    expect(q("care-chip-Aloe applied")!.disabled).toBe(true);
    expect(q("care-remove-Used HydraPlus post treatment")!.disabled).toBe(true);
    await act(async () => finish({ ok: true }));
  });

  it("each save carries the label the practitioner saw beside the shortcut id", async () => {
    const action = await mount();
    await act(async () => q("care-chip-Aloe applied")!.click());
    await act(async () => q("care-save")!.click());
    const fd = action.mock.calls[0][0] as FormData;
    expect(JSON.parse(fd.get("add_labels") as string)).toEqual(["Aloe applied"]);
  });

  it("a retry after a lost answer reuses its request id only for the same choices", async () => {
    const action = vi.fn<SaveFn>(async () => ({ ok: false, error: "Care provided did not save. Try again.", stale: false }));
    await mount({ action });
    await act(async () => q("care-chip-Aloe applied")!.click());
    await act(async () => q("care-save")!.click());
    await act(async () => q("care-save")!.click());
    const id = (n: number) => (action.mock.calls[n][0] as FormData).get("request_id");
    expect(id(1)).toBe(id(0));
    await act(async () => q("care-chip-Used HydraPlus post treatment")!.click());
    await act(async () => q("care-save")!.click());
    expect(id(2)).not.toBe(id(0));
  });

  it.each([
    ["reworded", [shortcuts[0], { id: S2, label: "Aloe declined" }]],
    ["archived", [shortcuts[0]]],
  ])("a selection made before the shortcut was %s keeps and sends the wording that was selected", async (_, refreshed) => {
    const action = await mount();
    await act(async () => q("care-chip-Aloe applied")!.click());
    await mount({ action, shortcuts: refreshed });
    expect(q("care-chip-Aloe declined")).toBeNull();
    expect(q("care-chip-Aloe applied")!.getAttribute("aria-pressed")).toBe("true");
    await act(async () => q("care-save")!.click());
    const fd = action.mock.calls[0][0] as FormData;
    expect([fd.get("add"), fd.get("add_labels")].map((v) => JSON.parse(v as string))).toEqual([[S2], ["Aloe applied"]]);
  });

  it("unselecting a reworded shortcut offers its new wording, unselected", async () => {
    const reworded = [shortcuts[0], { id: S2, label: "Aloe declined" }];
    const action = await mount();
    await act(async () => q("care-chip-Aloe applied")!.click());
    await mount({ action, shortcuts: reworded });
    await act(async () => q("care-chip-Aloe applied")!.click());
    expect(q("care-chip-Aloe declined")!.getAttribute("aria-pressed")).toBe("false");
    expect(q("care-not-saved")).toBeNull();
  });
});

describe("Care provided: leaving with a selection that is not saved", () => {
  const recorded = [{ id: A1, shortcutId: S1, label: "Used HydraPlus post treatment", recordedAt: "2026-12-18T14:00:00Z" }];
  async function leave() {
    const link = document.body.appendChild(document.createElement("a"));
    link.href = "/calendar";
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => { link.dispatchEvent(click); });
    link.remove();
    return click.defaultPrevented;
  }

  it("asks first, and Stay keeps the selection", async () => {
    await mount();
    expect(registeredGuardCount()).toBe(0);
    await act(async () => q("care-chip-Aloe applied")!.click());
    expect(await leave()).toBe(true);
    expect(q("confirm-dialog")!.textContent).toContain("Leave without saving?");
    await act(async () => q("confirm-dialog-cancel")!.click());
    expect(q("confirm-dialog")).toBeNull();
    expect(q("care-chip-Aloe applied")!.getAttribute("aria-pressed")).toBe("true");
    expect(registeredGuardCount()).toBe(1);
  });

  it("asks for a removal that is not saved too", async () => {
    await mount({ actions: recorded });
    await act(async () => q("care-remove-Used HydraPlus post treatment")!.click());
    await act(async () => q("confirm-dialog-confirm")!.click());
    expect(registeredGuardCount()).toBe(1);
  });

  it("stops asking once unselected, once saved, and never asks on a finished chart", async () => {
    await mount();
    await act(async () => q("care-chip-Aloe applied")!.click());
    await act(async () => q("care-chip-Aloe applied")!.click());
    expect(registeredGuardCount()).toBe(0);
    await act(async () => q("care-chip-Aloe applied")!.click());
    await act(async () => q("care-save")!.click());
    expect(registeredGuardCount()).toBe(0);
    await act(async () => q("care-chip-Aloe applied")!.click());
    await mount({ readOnly: true });
    expect(registeredGuardCount()).toBe(0);
  });

  it("keeps asking after a refused save", async () => {
    await mount({ action: vi.fn<SaveFn>(async () => ({ ok: false, error: "Refused.", stale: false })) });
    await act(async () => q("care-chip-Aloe applied")!.click());
    await act(async () => q("care-save")!.click());
    expect(registeredGuardCount()).toBe(1);
  });
});
