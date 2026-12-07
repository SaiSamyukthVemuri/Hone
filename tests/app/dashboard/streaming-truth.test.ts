import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { SecondaryStackSkeleton } from "@/app/(app)/dashboard/secondary-stack";
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const PAGE = read("app/(app)/dashboard/page.tsx");
const STACK = read("app/(app)/dashboard/secondary-stack.tsx");
function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
}
const PAGE_CODE = codeOnly(PAGE);
const STACK_CODE = codeOnly(STACK);
const SKELETON_HTML = renderToStaticMarkup(
  createElement(SecondaryStackSkeleton),
);
describe("1 — the roster does not wait for the secondary stack", () => {
  it("the page awaits none of the six secondary reads", () => {
    for (const promise of [
      "attentionSourcesPromise",
      "practiceMetricsPromise",
      "followUpAssistantPromise",
      "expiringSuppliesPromise",
      "gettingStartedSignalsPromise",
    ]) {
      expect(
        PAGE_CODE,
        `${promise} is still awaited in the page — the roster waits on it`,
      ).not.toMatch(new RegExp(`await\\s+${promise}\\b`));
    }
  });
  it("the secondary stack sits behind exactly one Suspense boundary", () => {
    expect(PAGE_CODE).toContain("fallback={<SecondaryStackSkeleton />}");
    expect(PAGE_CODE).toContain("<SecondaryStack");
    const pageBody = PAGE_CODE.slice(0, PAGE_CODE.indexOf("function AppointmentRow("));
    expect(pageBody.match(/<Suspense\b/g)?.length ?? 0).toBe(2);
    expect(PAGE_CODE).toMatch(/<Suspense fallback=\{null\}>\s*<BirthdayTodayBadge/);
    expect(PAGE_CODE).toContain("fallback={<NeedsAttentionSkeleton />}");
    expect(PAGE_CODE.match(/fallback=\{<SecondaryStackSkeleton \/>\}/g)).toHaveLength(1);
  });
  it("the boundary is KEYED on day and period — an unkeyed one re-blocks navigation", () => {
    expect(PAGE_CODE).toMatch(
      /<Suspense\s+key=\{`\$\{selectedDayLocal\}:\$\{period\}:\$\{rosterScope\}`\}/,
    );
    expect(PAGE_CODE).toMatch(
      /<Suspense\s+key=\{`needs:\$\{selectedDayLocal\}:\$\{period\}:\$\{rosterScope\}`\}/,
    );
  });
});
describe("2 — the fallback claims nothing", () => {
  it("renders no digit — UNKNOWN is not ZERO", () => {
    expect(SKELETON_HTML.replace(/<[^>]*>/g, "")).not.toMatch(/\d/);
    expect(SKELETON_HTML.replace(/<[^>]*>/g, "")).not.toContain("$");
  });
  it("renders no words at all", () => {
    const text = SKELETON_HTML.replace(/<[^>]*>/g, "").trim();
    expect(text, `fallback rendered visible text: ${text}`).toBe("");
  });
  it("makes none of the forbidden absence claims", () => {
    for (const claim of [
      "No appointments",
      "Not recorded",
      "No watch/plan",
      "No history",
      "no charted",
      "nothing",
      "Setup complete",
      "steps complete",
      "To do",
      "Birthdays",
    ]) {
      expect(
        SKELETON_HTML,
        `fallback claims: ${claim}`,
      ).not.toContain(claim);
    }
  });
  it("is decorative to assistive tech, and announces once at the container", () => {
    expect(SKELETON_HTML).toContain('aria-busy="true"');
    expect(SKELETON_HTML.match(/aria-busy/g)?.length ?? 0).toBe(1);
    expect(SKELETON_HTML).toContain('aria-hidden="true"');
  });
});
describe("3 — a failed secondary read cannot speak for the clinical record", () => {
  it("no clinical read moved into the streamed stack", () => {
    for (const clinical of [
      "getBeforeTodayPreviews",
      "loadLastChartedTreatmentsForClients",
      "buildAppointmentPrepMemory",
      "toDashboardPrepSummary",
    ]) {
      expect(STACK_CODE, `${clinical} must not be in the streamed stack`)
        .not.toContain(clinical);
    }
  });
});
describe("5 — mobile geometry", () => {
  it("the fallback reserves height rather than collapsing to nothing", () => {
    expect(SKELETON_HTML).toMatch(/h-\d+/);
    expect(SKELETON_HTML.match(/h-\d+/g)?.length ?? 0).toBeGreaterThanOrEqual(6);
  });
  it("nothing in the fallback is interactive", () => {
    for (const interactive of ["<a", "<button", "<input", "href=", "onClick"]) {
      expect(SKELETON_HTML).not.toContain(interactive);
    }
  });
});
describe("negative controls — this suite is not vacuous", () => {
  it("BOUNDARY IS REAL: the page renders the stack ONLY inside Suspense", () => {
    const stackAt = PAGE_CODE.indexOf("<SecondaryStack");
    const suspenseAt = PAGE_CODE.lastIndexOf("<Suspense", stackAt);
    const closeAt = PAGE_CODE.indexOf("</Suspense>", suspenseAt);
    expect(suspenseAt).toBeGreaterThan(-1);
    expect(stackAt).toBeGreaterThan(suspenseAt);
    expect(stackAt).toBeLessThan(closeAt);
  });
  it("PARALLELISM KEPT: the six promises are still STARTED in the page, before the roster", () => {
    const firstPromise = PAGE_CODE.indexOf("const attentionSourcesPromise =");
    const roster = PAGE_CODE.indexOf("const { data: apptRows");
    expect(firstPromise).toBeGreaterThan(-1);
    expect(roster).toBeGreaterThan(-1);
    expect(
      firstPromise,
      "the secondary promises must start BEFORE the roster query",
    ).toBeLessThan(roster);
    for (const starter of [
      "getIntakesAwaitingReview(",
      "getPracticeDashboardMetrics(",
      "getMissingRecordsAssistant(",
      "getExpiringSterileItems(",
      "getGettingStartedSignals(",
    ]) {
      expect(PAGE_CODE, `${starter} must be invoked in the PAGE`).toContain(starter);
      expect(
        STACK_CODE,
        `${starter} must NOT be invoked in the child — that would delay it`,
      ).not.toContain(starter);
    }
  });
});
