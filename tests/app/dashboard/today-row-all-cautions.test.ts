import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RowSafetyLines } from "@/app/(app)/dashboard/row-safety-lines";
import { buildTodayWorkflow, type TodayWorkflowInput } from "@/lib/dashboard/today-workflow";

const source = (file: string) => readFileSync(join(process.cwd(), "app/(app)/dashboard", file), "utf8");

describe("the today row shows every caution without a press", () => {
  it("keeps each different caution from the last visit", () => {
    const [item] = buildTodayWorkflow([{
      appointmentId: "a", clientId: "c", clientName: "Synthetic Client", timeLabel: "10:00", status: "confirmed", serviceName: null, unavailable: false,
      hasHistory: true, nextVisitNote: null, cautionNote: "Chin: start lower", cautionNotes: ["Chin: start lower", " ", "Lip: pacemaker"], setupLine: null,
      reminders: [], intake: "reviewed", charting: "none",
    } as unknown as TodayWorkflowInput]).items;
    expect(item.cautions).toEqual(["Chin: start lower", "Lip: pacemaker"]);
  });

  it("writes them all out, with nothing to open", () => {
    const html = renderToStaticMarkup(createElement(RowSafetyLines, {
      pinnedNotes: null, unavailable: false, caution: "Chin: start lower", cautionSource: "From the last visit", moreCautions: ["Lip: pacemaker", "Neck: keloid risk"],
    }));
    for (const line of ["Chin: start lower", "Lip: pacemaker", "Neck: keloid risk"]) expect(html).toContain(`Caution: ${line}`);
    expect(html).not.toMatch(/<details|<button/);
  });

  it("the page and the row pass them on", () => {
    expect(source("page.tsx")).toContain("cautionNotes: preview?.cautionNotes ?? []");
    expect(source("appointment-row.tsx")).toContain("moreCautions={history?.cautions.slice(1)}");
  });
});
