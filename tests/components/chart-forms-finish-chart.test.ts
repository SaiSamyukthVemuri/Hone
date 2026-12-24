// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
const push = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/records/actions", () => ({ markAftercareExplainedAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: () => undefined, replace: () => undefined }) }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/link-visit-actions", () => ({ linkChartToVisitAction: vi.fn() }));
const editStarted = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", () => ({ editSessionStartedAtAction: editStarted }));
const upload = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({ uploadTreatmentImageAction: upload }));
const { act, createElement: h, useEffect } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ChartingVisitSaveProvider, useVisitSave } = await import("@/components/charting-visit-save");
const { ClinicalNotesSection } = await import("@/components/clinical-notes-section");
const { EditSessionStartedAt } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/EditSessionStartedAt");
const { SessionPhotoUpload } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/SessionPhotoUpload");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Api = ReturnType<typeof useVisitSave>;
let api: Api = null;
function Probe() {
  const save = useVisitSave();
  useEffect(() => { api = save; });
  return null;
}
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});
async function mount(child: ReturnType<typeof h>) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(h(ChartingVisitSaveProvider, null, h(Probe), child)));
}
async function statuses() {
  let out: { outcome: { status: string } }[] | null = null;
  await act(async () => { out = (await api!.saveVisit()) as never; });
  return out!.map((r) => r.outcome.status);
}
function type(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
const click = (label: string) => act(async () => { [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!.click(); });

const section = { kind: "consultation" as const, label: "Consultation notes", description: "d", placeholder: "p", notes: [], total: 0 };
const noop = (async () => ({ ok: true })) as never;

describe("Finish chart never silently loses a chart-page entry (Codex on #2295)", () => {
  it("an unsaved consultation note holds the visit save; an untouched one has nothing to save", async () => {
    await mount(h(ClinicalNotesSection, { clientId: "c1", variant: "compact", sections: [section], addAction: noop, reviseAction: noop } as never));
    await click("Add note");
    expect(await statuses()).toEqual(["nothing"]);
    await act(async () => type(host.querySelector("textarea")!, "Coarse terminal hair on the chin"));
    expect(await statuses()).toEqual(["held"]);
  });

  it("an edited, unsaved start time holds the visit save", async () => {
    await mount(h(EditSessionStartedAt, { sessionId: "s1", clientId: "c1", startedAtIso: "2026-12-17T15:00:00.000Z" }));
    expect(await statuses()).toEqual(["nothing"]);
    const open = [...host.querySelectorAll("button")].find((b) => /edit|change/i.test(b.textContent ?? ""))!;
    await act(async () => open.click());
    await act(async () => type(host.querySelector("input")!, "2026-12-17T09:30"));
    expect(await statuses()).toEqual(["held"]);
    expect(editStarted).not.toHaveBeenCalled();
  });

  it("a photo still uploading holds the visit save", async () => {
    upload.mockImplementation(() => new Promise(() => undefined));
    await mount(h(SessionPhotoUpload, { clientId: "c1", sessionId: "s1" }));
    expect(await statuses()).toEqual(["nothing"]);
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "a.jpg", { type: "image/jpeg" });
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(await statuses()).toEqual(["held"]);
  });
});

it.each(["retry", "discard"])("holds completion after failure until explicit %s", async (choice) => {
  upload.mockRejectedValueOnce(new Error("lost reply")).mockResolvedValueOnce({ ok: true });
  await mount(h(SessionPhotoUpload, { clientId: "c1", sessionId: "s1" }));
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [new File(["x"], "a.jpg", { type: "image/jpeg" })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(await statuses()).toEqual(["held"]);
  if (choice === "retry") {
    await click("Retry 1 photo");
    expect(upload.mock.calls[1][0].get("uploadId")).toBe(upload.mock.calls[0][0].get("uploadId"));
  } else {
    await click("Discard retries");
    expect(await statuses()).toEqual(["held"]);
    await click("Keep retries");
    expect(await statuses()).toEqual(["held"]);
    await click("Discard retries");
    await click("Confirm discard");
    expect(upload).toHaveBeenCalledTimes(1);
  }
  expect(await statuses()).toEqual(["nothing"]);
});

it("navigates only after the tracked chart is confirmed for this client and session", async () => {
  const { FinishChartButton } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace");
  const action = vi.fn<(fd: FormData) => Promise<{ ok: true } | { ok: false; error: string }>>()
    .mockResolvedValueOnce({ ok: false, error: "Save a treatment first." })
    .mockResolvedValueOnce({ ok: true });
  await mount(h(FinishChartButton, { view: "classic", finish: {
    sessionId: "s1", doneHref: "/sessions", aftercareExplained: true, completion: { clientId: "c1", action },
  } }));
  const finish = host.querySelector("button")!;
  await act(async () => finish.click());
  expect(action).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(action.mock.calls[0]![0])).toEqual({ session_id: "s1", client_id: "c1" });
  expect(push).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Save a treatment first.");
  await act(async () => finish.click());
  expect(action).toHaveBeenCalledTimes(2);
  expect(push).toHaveBeenCalledExactlyOnceWith("/sessions");
});

it("holds a date-only consultation revision until the edit is cancelled", async () => {
  const note = {
    id: "n1", client_id: "c1", studio_id: "s", practitioner_id: "p", kind: "consultation" as const,
    body: "Original", areas: [], occurred_at: "2026-03-10T00:00:00Z", created_at: "2026-03-10T00:00:00Z",
    author_name: "P", is_superseded: false, supersedes_note_id: null,
  };
  await mount(h(ClinicalNotesSection, { clientId: "c1", variant: "compact", sections: [{ ...section, notes: [note], total: 1 }], addAction: noop, reviseAction: noop }));
  await click("Revise current");
  expect(await statuses()).toEqual(["nothing"]);
  await act(async () => type(host.querySelector<HTMLInputElement>("input[type=date]")!, "2025-03-03"));
  expect(await statuses()).toEqual(["held"]);
  await click("Cancel");
  expect(await statuses()).toEqual([]);
});

it("retains a newer next-visit edit when an older save finishes", async () => {
  const { NextVisitNoteForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/NextVisitNoteForm");
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const action = vi.fn(async (fd: FormData) => { expect(fd.get("session_id")).toBe("s1"); await wait; return { ok: true as const, cleared: false }; });
  await mount(h(NextVisitNoteForm, { sessionId: "s1", clientId: "c1", initialNote: "", action }));
  const field = host.querySelector("textarea")!;
  await act(async () => type(field, "first"));
  let saving!: ReturnType<NonNullable<Api>["saveVisit"]>;
  await act(async () => { saving = api!.saveVisit(); });
  await act(async () => type(field, "newer"));
  await act(async () => { release(); await saving; });
  expect((await saving)?.[0].outcome.status).toBe("held");
  expect(field.value).toBe("newer");
  expect(await statuses()).toEqual(["saved"]);
  expect(action.mock.calls[1][0].get("expected_next_session_note")).toBe("first");
  expect(action.mock.calls[1][0].get("next_session_note")).toBe("newer");
});
