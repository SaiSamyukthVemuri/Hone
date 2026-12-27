import { describe, expect, it } from "vitest";
import { existingChartHref, visitAlreadyCharted } from "@/lib/sessions/visit-already-charted";

const chart = { modality: "electrolysis", practitioner_id: "ana", appointment_id: "visit" } as Parameters<typeof visitAlreadyCharted>[1];

describe("the visit already has a chart", () => {
  it("names the chart, who started it and what was not started", () => {
    expect(visitAlreadyCharted("laser", chart, "bo", "Ana Silva")).toBe("This appointment already has an electrolysis chart, started by Ana Silva. That chart is open below. No laser chart was started.");
    expect(visitAlreadyCharted("electrolysis", chart, "bo", null)).toBe("This appointment already has an electrolysis chart, started by another practitioner. That chart is open below. No second chart was started.");
    expect(visitAlreadyCharted("electrolysis", { ...chart, modality: "laser" }, "ana", "Ana Silva")).toBe("This appointment already has a laser chart that you started. That chart is open below. No electrolysis chart was started.");
  });
  it("says nothing after a double tap, on a walk-in chart, or for an unknown value in the link", () => {
    expect(visitAlreadyCharted("electrolysis", chart, "ana", "Ana Silva")).toBeNull();
    expect(visitAlreadyCharted("laser", { ...chart, appointment_id: null }, "bo", "Ana Silva")).toBeNull();
    for (const asked of [undefined, "", "waxing", ["laser"]]) expect(visitAlreadyCharted(asked, chart, "bo", "Ana Silva")).toBeNull();
  });
  it("carries only the asked treatment in the link", () => {
    expect(existingChartHref("client", "chart", "laser")).toBe("/clients/client/sessions/chart?asked=laser");
  });
});
