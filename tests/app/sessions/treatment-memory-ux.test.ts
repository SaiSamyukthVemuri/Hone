import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const FORM = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx",
);
const LABELS = read("lib/sessions/charting-labels.ts");
const SNAPSHOT = read("lib/sessions/treatment-setup-snapshot.ts");
const BLOCKS_VIEW = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view.tsx",
);
const SESSION_PAGE = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/page.tsx",
);
const NEW_SESSION_PAGE = read("app/(app)/clients/[id]/sessions/new/page.tsx");
const APPOINTMENT_PAGE = read("app/(app)/calendar/[id]/page.tsx");
const CLIENT_PAGE = read("app/(app)/clients/[id]/page.tsx");
const TIMELINE = read("components/client-appointment-timeline.tsx");
const SUMMARY_COMPONENT = read("components/last-session-summary.tsx");
function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*\/\/|^\s*\{?\/\*|^\s*\*/.test(line))
    .join("\n");
}
describe("1. a new treatment area never auto-copies the previous area", () => {
  it("the plan-area seed applies only when the session has no areas yet", () => {
    expect(BLOCKS_VIEW).toMatch(
      /defaultPrimaryArea=\{blocks\.length === 0 && !planAreaUsed \? defaultPrimaryArea : null\}/,
    );
  });
  it("the create draft never seeds the area from the previous block", () => {
    const initial = FORM.slice(
      FORM.indexOf("function initialDraft"),
      FORM.indexOf("export function BlockSetupForm"),
    );
    expect(initial).toMatch(/const seed = defaultPrimaryArea\?\.trim\(\) \|\| ""/);
    expect(initial).toMatch(/primaryArea: seed/);
    expect(initial).toMatch(/areas: seed \?/);
    expect(initial).not.toMatch(/previousBlock/);
  });
});
describe("2. copy settings: area-aware", () => {
  const copyFn = codeOnly(FORM).slice(
    codeOnly(FORM).indexOf("function copySettings"),
    codeOnly(FORM).indexOf("function runSave"),
  );
  it("prefers the most recent saved area matching the selected area", () => {
    expect(copyFn).toMatch(/wantedArea/);
    expect(copyFn).toMatch(
      /\(b\.primary_area \?\? ""\)\.trim\(\)\.toLowerCase\(\) === wantedArea/,
    );
  });
  it("shows a clear message, including the no-match case", () => {
    expect(copyFn).toMatch(/No previous treatment area to copy from\./);
    expect(copyFn).toMatch(/No earlier \$\{draft\.primaryArea\.trim\(\)\} settings/);
    expect(FORM).toMatch(/\{copyMessage && !isNewView && \(/);
    expect(FORM).toMatch(/\{isNewView && copyMessage && \(/);
  });
  it("the wording never implies cross-session copying (review patch)", () => {
    expect(FORM).toMatch(/Copy settings from another area in this session/);
    expect(FORM).not.toMatch(/Copy settings from last treatment area/);
    const messages = copyFn.match(/setCopyMessage\([\s\S]*?\);/g) ?? [];
    expect(messages.length).toBeGreaterThanOrEqual(3);
    for (const m of messages.filter((x) => x.includes("Copied"))) {
      expect(m).toMatch(/in this session/);
    }
  });
});
describe("5 + 6. per-area summary and ONE combined warning box", () => {
  it("the shared component renders one mini-summary per treatment area", () => {
    expect(SUMMARY_COMPONENT).toMatch(/summary\.areas\.map\(\(area\)/);
    expect(SUMMARY_COMPONENT).toMatch(/Tolerance/);
    expect(SUMMARY_COMPONENT).toMatch(/Response/);
  });
  it("the combined box carries Watch lines AND the Plan, under one heading", () => {
    expect(SUMMARY_COMPONENT).toMatch(/From last visit, for today/);
    expect(SUMMARY_COMPONENT).toMatch(/Watch:<\/span>/);
    expect(SUMMARY_COMPONENT).toMatch(/Plan:<\/span>/);
  });
  it("no surface renders the old separate warning boxes any more", () => {
    expect(NEW_SESSION_PAGE).not.toMatch(/Watch today/);
    expect(NEW_SESSION_PAGE).not.toMatch(/cautionFlagged/);
    expect((NEW_SESSION_PAGE.match(/<FromLastVisitForToday /g) ?? []).length).toBe(1);
    expect(APPOINTMENT_PAGE).not.toMatch(/<FromLastVisitForToday /);
    expect(APPOINTMENT_PAGE).not.toMatch(/<AreaSummaries /);
    expect(APPOINTMENT_PAGE).not.toMatch(/cautionFlagged/);
    const CARD = readFileSync(
      path.join(ROOT, "components/appointment-prep-memory-card.tsx"),
      "utf8",
    );
    expect((CARD.match(/Watch today/g) ?? []).length).toBe(1);
    expect((CARD.match(/notes\.forNextVisit\.label/g) ?? []).length).toBe(1);
    expect((CARD.match(/notes\.cautions\.map/g) ?? []).length).toBe(1);
  });
  it("no misleading first-area-only labeling remains", () => {
    for (const page of [APPOINTMENT_PAGE, NEW_SESSION_PAGE]) {
      expect(page).not.toMatch(/Settings \(first area\)/);
      expect(page).not.toMatch(/blockCount/);
    }
  });
  it("practitioner-facing copy says treatment area, not block", () => {
    expect(SUMMARY_COMPONENT).not.toMatch(/>[^<]*\bblock\b[^<]*</i);
  });
});
describe("4. back navigation returns to the Sessions tab", () => {
  it("session detail and new-session back links carry ?tab=sessions", () => {
    expect(SESSION_PAGE).toMatch(/href=\{`\/clients\/\$\{id\}\?tab=sessions`\}/);
    expect(NEW_SESSION_PAGE).toMatch(
      /href=\{`\/clients\/\$\{encodeURIComponent\(id\)\}\?tab=sessions`\}/,
    );
  });
});
describe("7. bucketed charting form", () => {
  it("PR #199 order: tolerance, then observations & skin response; next visit moved to the session level", () => {
    const resp = FORM.indexOf("Client tolerance");
    const obs = FORM.indexOf("{OBSERVATIONS_RESPONSE_HEADING}");
    expect(resp).toBeGreaterThan(-1);
    expect(obs).toBeGreaterThan(resp);
    expect(FORM.indexOf(">For next visit<")).toBe(-1);
  });
  it("each bucket explains its purpose", () => {
    expect(FORM).toMatch(/\{OBSERVATIONS_RESPONSE_HELPER\}/);
    expect(LABELS).toMatch(/What you saw and how the skin responded/);
    expect(LABELS).toMatch(/What you saw during treatment/);
    expect(LABELS).toMatch(/How the client's skin reacted/);
    expect(FORM).toMatch(/Optional\. How did the client tolerate this area\?/);
    expect(FORM).not.toMatch(
      /Anything to watch or do differently on this area next time\./,
    );
  });
});
describe("8. Sessions tab information order", () => {
  it("treatment time, then chronological treatment, then separate appointment audit", () => {
    // The Sessions tab body moved into SessionsTab; page.tsx mounts it.
    expect(CLIENT_PAGE).toMatch(/\{sessionTimeline && \(\s*<SessionsTab/);
    const sessionsTab = readFileSync("app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx", "utf8");
    const ttt = sessionsTab.indexOf("<TreatmentTimeCard");
    const last = sessionsTab.indexOf(">Treatment timeline</h2>");
    const timeline = sessionsTab.indexOf("<ClientAppointmentTimeline");
    expect(ttt).toBeGreaterThan(-1);
    expect(last).toBeGreaterThan(ttt);
    expect(timeline).toBeGreaterThan(last);
  });
  it("Needs charting renders above Upcoming in the appointment timeline", () => {
    const groupsBlock = TIMELINE.slice(
      TIMELINE.indexOf("const groups: Group[]"),
      TIMELINE.indexOf("const groupByKey"),
    );
    const needs = groupsBlock.indexOf('"needsCharting"');
    const upcoming = groupsBlock.indexOf('"upcoming"');
    expect(needs).toBeGreaterThan(-1);
    expect(upcoming).toBeGreaterThan(needs);
  });
});
