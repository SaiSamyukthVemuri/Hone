// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { profileById } from "@/lib/machines/catalogue";
import { blankDraft, canTranscribe, checkedReadings, screenRequest } from "@/lib/treatment-review/capture-readings";
import { firstGroup } from "@/lib/machines/setting-groups";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { MachineSettingDraft } from "@/components/machines/machine-setting-draft";
import { localJson } from "@/lib/treatment-review/local-ai";

vi.mock("@/lib/treatment-review/local-ai", () => ({ localJson: vi.fn() }));
const profile = profileById("dectro-apilus:senior-3g")!;
const mode = profile.modes.find(m => m.key === "flash")!;
const readings = [
  { id: "_mode::::hf_pulse_time", value: "0.04", unit: "s" },
  { id: "_mode::::hf_intensity", value: "32", unit: "%" },
  { id: "_mode::::pulse_count", value: "2", unit: "count" },
];
const output = { matches: true, readings };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("checks the current catalogue, machine holds and untouched single-group drafts", () => {
  expect(canTranscribe(profile, mode)).toBe(true);
  expect(canTranscribe(profile, { ...mode, captureHold: "Pending" })).toBe(false);
  expect(checkedReadings({ ...profile, version: 2 }, mode, output)).toBeNull();
  expect(blankDraft(firstGroup())).toBe(true);
  expect(blankDraft([{ ...firstGroup()[0], recorded: true }])).toBe(false);
  expect(blankDraft([{ ...firstGroup()[0], values: { other: "1" } }])).toBe(false);
  expect(blankDraft([...firstGroup(), ...firstGroup()])).toBe(false);
  expect(checkedReadings(profile, mode, output)?.map(f => f.value)).toEqual(["0.04", "32", "2"]);
});

it("keeps xCell MultiPlex stages distinct and retired UL out of transcription", () => {
  const pur = profileById("dectro-apilus:xcell-pur")!;
  const multiplex = pur.modes.find(m => m.key === "multiplex")!;
  expect(screenRequest(pur, multiplex)).not.toContain("displayed_ul");
  const staged = [
    ["slow_thermolysis::slow_thermolysis::slow_thermolysis_duration", "1.82", "s"],
    ["slow_thermolysis::slow_thermolysis::slow_thermolysis_intensity", "11", "%"],
    ["snap::snap::snap_duration", "0.043", "s"],
    ["snap::snap::snap_intensity", "76", "%"],
    ["snap::snap::snap_count", "2", "count"],
  ].map(([id,value,unit]) => ({id,value,unit}));
  expect(checkedReadings(pur, multiplex, { matches: true, readings: staged })?.length).toBe(5);
});

it.each([
  { ...output, matches: false }, { ...output, unexpected: true },
  { matches: true, readings: readings.slice(1) }, { matches: true, readings: [readings[0], readings[0], readings[2]] },
  ...[{ unit: "ms" }, { value: "0.040" }, { value: "1e2" }, { value: "-1" }, { value: 1 }, { id: "bogus" }]
    .map(bad => ({ matches: true, readings: [{ ...readings[0], ...bad }, ...readings.slice(1)] })),
  { matches: true, readings: [readings[0], { ...readings[1], value: "101" }, readings[2]] },
])("rejects invalid or ambiguous output %#", invalid => {
  expect(checkedReadings(profile, mode, invalid)).toBeNull();
});

async function setup() {
  vi.stubEnv("NEXT_PUBLIC_HONE_TREATMENT_REVIEW", "1");
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 100, height: 100, close: vi.fn() })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new Blob(["machine"])));
  const change = vi.fn();
  const view = document.createElement("div");
  root = createRoot(view);
  await act(async () => root!.render(createElement(MachineSettingDraft, {profile, mode, onDraftChange: change})));
  change.mockClear();
  const file = view.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(file, "files", {value: [new File(["image"], "test.png", { type: "image/png" })]});
  await act(async () => {
    file.dispatchEvent(new Event("change", {bubbles:true}));
    await vi.waitFor(() => expect(localJson).toHaveBeenCalled());
  });
  return {view, change};
}

it("applies verified readings through the real draft editor only after each value is checked", async () => {
  vi.mocked(localJson).mockResolvedValueOnce(output);
  const { view, change } = await setup();
  const confirm = Array.from(view.querySelectorAll("button")).find(b => b.textContent === "Fill draft settings")!;
  const checks = view.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect(checks).toHaveLength(3);
  act(() => checks[0].click());
  expect(confirm.disabled).toBe(true);
  expect(change).not.toHaveBeenCalled();
  act(() => checks[1].click());
  act(() => checks[2].click());
  act(() => confirm.click());
  expect(change.mock.lastCall?.[0].groups[0].readings.map((r: { value: {value: number} }) => r.value.value)).toEqual([0.04,32,2]);
  expect(view.querySelector('input[type="file"]')).toBeNull();
});

it("aborts a pending photo when manual input arrives", async () => {
  vi.mocked(localJson).mockClear().mockImplementationOnce(() => new Promise(() => {}));
  const { view } = await setup();
  const signal = vi.mocked(localJson).mock.calls[0][2];
  const input = view.querySelector<HTMLInputElement>('[data-testid="reading-hf_intensity"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "45");
    input.dispatchEvent(new Event("input", {bubbles: true}));
  });
  expect(signal.aborted).toBe(true);
  expect(view.querySelector('input[type="file"]')).toBeNull();
});
