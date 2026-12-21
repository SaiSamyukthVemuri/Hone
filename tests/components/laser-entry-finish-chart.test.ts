// @vitest-environment jsdom
import { act, createElement as h, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChartingVisitSaveProvider, useVisitSave, type SectionResult } from "@/components/charting-visit-save";
import { LogLaserEntryForm } from "@/components/log-laser-entry-form";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let api: ReturnType<typeof useVisitSave> = null;
function Probe() {
  const save = useVisitSave();
  useEffect(() => { api = save; });
  return null;
}
const action = vi.fn();

beforeEach(async () => {
  action.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(h(ChartingVisitSaveProvider, null, h(Probe),
    h(LogLaserEntryForm, { sessionId: "s", clientId: "c", lastEntry: null, treatmentCounts: {}, action }))));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function saveVisit(): Promise<SectionResult[] | null> {
  let out: SectionResult[] | null = null;
  await act(async () => { out = await api!.saveVisit(); });
  return out;
}

describe("Finish chart never discards a laser entry that was not added", () => {
  it("holds the visit save while the laser form has an unadded entry", async () => {
    const notes = host.querySelector("textarea")!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(notes, "Mild erythema");
      notes.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const results = await saveVisit();
    expect(results?.map(r => r.outcome.status)).toEqual(["held"]);
    expect(action).not.toHaveBeenCalled();
  });

  it("has nothing to save when the laser form is untouched", async () => {
    const results = await saveVisit();
    expect(results?.map(r => r.outcome.status)).toEqual(["nothing"]);
  });
});
