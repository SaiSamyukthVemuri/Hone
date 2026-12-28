// @vitest-environment jsdom
import { act, createElement as h, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { ChartingVisitDraftProvider, NEXT_VISIT_NOTE_DRAFT, useReportVisitDraft, useVisitDraftSummary, useVisitMachineContext } from "@/components/charting-visit-draft";
import { ChartingVisitSaveProvider, useRegisterVisitSaver, useVisitSave } from "@/components/charting-visit-save";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("updates the draft summary and saves the latest text without rendering an unrelated editor", async () => {
  const saved: string[] = [];
  const counts = { editor: 0 };
  function Treatment() {
    counts.editor++;
    useVisitMachineContext(null);
    useReportVisitDraft("block", { machine: null, unsaved: false, attention: false, draftAreas: ["Chin"] });
    useRegisterVisitSaver("block", "Treatment", useRef(null), async () => {
      saved.push("block");
      return { status: "saved" };
    });
    return null;
  }
  function Note() {
    const [text, setText] = useState("");
    useReportVisitDraft(NEXT_VISIT_NOTE_DRAFT, { machine: null, unsaved: !!text, attention: false, draftAreas: [], activity: String(text.length) });
    useRegisterVisitSaver("note", "Note", useRef(null), async () => {
      saved.push(text);
      return { status: "saved" };
    });
    return h("button", { onClick: () => setText(t => t + "a") }, "Edit");
  }
  function Summary() {
    const draft = useVisitDraftSummary();
    const api = useVisitSave();
    return h("button", { disabled: !api?.hasSections, onClick: () => void api?.saveVisit() },
      [draft.draftAreas.join(), draft.unsaved, draft.unsavedTreatment, api?.results?.length ?? 0].join(","));
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    act(() => root.render(h(ChartingVisitDraftProvider, { children: h(ChartingVisitSaveProvider,
      { children: [h(Treatment, { key: "block" }), h(Note, { key: "note" }), h(Summary, { key: "summary" })] }) })));
    const [edit, save] = host.querySelectorAll("button");
    const before = counts.editor;
    expect(save!.textContent).toBe("Chin,false,false,0");
    act(() => edit!.click());
    act(() => edit!.click());
    expect(save!.textContent).toBe("Chin,true,false,0");
    expect(counts.editor, "editing a note").toBe(before);
    await act(async () => save!.click());
    expect(saved).toEqual(["block", "aa"]);
    expect(save!.textContent).toBe("Chin,true,false,2");
    expect(counts.editor, "saving a visit").toBe(before);
  } finally {
    act(() => root.unmount());
  }
});
