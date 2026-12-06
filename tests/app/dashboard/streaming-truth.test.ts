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
  it("the roster's OWN reads are still awaited by the page, not streamed", () => {
    for (const rosterRead of [
      "paymentStatesPromise",
      "beforeTodayPreviewsPromise",
      "prepLoadsPromise",
    ]) {
      expect(
        PAGE_CODE,
        `${rosterRead} must still be awaited in the page`,
      ).toMatch(new RegExp(`await\\s+${rosterRead}\\b`));
    }
    expect(STACK_CODE).not.toContain("beforeTodayPreviews");
    expect(STACK_CODE).not.toContain("prepLoads");
    expect(STACK_CODE).not.toContain("paymentStates");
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
  it("does NOT reuse the clinical unavailable copy — pending is not failed", () => {
    expect(STACK_CODE).not.toContain("CLINICAL_UNAVAILABLE_HEADLINE");
    expect(SKELETON_HTML).not.toMatch(/could ?n[o']t load/i);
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
  it("the page still owns the two-authority truth guard", () => {
    expect(PAGE_CODE).toContain("prepSummary.hasTreatment");
    expect(PAGE_CODE).toContain("prepSummary.unavailable");
  });
  it("settleLater still guards the widened start-to-await window", () => {
    expect(PAGE_CODE).toContain("const settleLater =");
    expect(PAGE_CODE).toContain("promise.catch(() => undefined)");
  });
});
describe("4 — nothing about what renders changed", () => {
  it("every moved card renders from the same component and props", () => {
    expect(STACK_CODE).toContain("<NeedsAttentionPanel");
    expect(STACK_CODE).toContain("<BirthdaysThisMonth");
    expect(STACK_CODE).toContain("<PracticeSnapshot");
    expect(STACK_CODE).toContain("livemode={inferStripeLivemode()}");
    expect(STACK_CODE).toContain("<BookingSetupCard readiness={readiness} staffManaged={staffManaged} />");
    expect(STACK_CODE).toContain('href="/dashboard/capacity"');
    expect(STACK_CODE).toContain('href="/getting-started"');
  });
  it("the To-do model is built from the operational sources", () => {
    expect(STACK_CODE).toContain("buildDashboardTodo({");
    for (const field of [
      "assistant: followUpAssistant",
      "supplies: expiringSupplies",
      "metrics: procedureActions",
      "intakesAwaitingReviewCount",
      "activeServicesCount",
      "paymentStatus",
    ]) {
      expect(STACK_CODE).toContain(field);
    }
  });
  it("readiness and setup-completion keep their existing derived authority", () => {
    expect(STACK_CODE).toContain("await bookingReadiness");
    expect(STACK_CODE).not.toContain("computeBookingReadiness(");
    expect(STACK_CODE).not.toContain("getNewClientReadiness(");
    expect(STACK_CODE).toContain('readiness.status !== "ready"');
    expect(STACK_CODE).toContain("gettingStarted.autoDone === gettingStarted.autoTotal");
    expect(STACK_CODE).not.toMatch(/\.from\(/);
    expect(STACK_CODE).not.toContain("createClient");
  });
  it("the page no longer duplicates any of it", () => {
    expect(PAGE_CODE).not.toContain("<DashboardTodoList");
    expect(PAGE_CODE).not.toContain("<BirthdaysThisMonth");
    expect(PAGE_CODE).not.toContain("<PracticeSnapshot");
    expect(PAGE_CODE).not.toContain("buildDashboardTodo");
  });
});
describe("5 — mobile geometry", () => {
  it("the streamed stack keeps the page's own vertical rhythm", () => {
    expect(STACK_CODE).toContain('className="flex flex-col gap-10"');
    expect(SKELETON_HTML).toContain("flex flex-col gap-10");
  });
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
  it("the child receives promises, not resolved values", () => {
    expect(STACK_CODE).toContain("attentionSources: Promise<");
    expect(STACK_CODE).toContain("await attentionSources");
  });
});
