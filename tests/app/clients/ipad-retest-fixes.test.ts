import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const TAB = read("components/profile-tab.ts");
const PAGE = read("app/(app)/clients/[id]/page.tsx");
const FORM = read("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx");
const INFO = read("components/session-performer-line.tsx");
const SUM = read("components/last-session-summary.tsx");
describe("1. Messages tab actually opens", () => {
  it("isProfileTab accepts messages (the bug: validator omitted it)", () => {
    expect(TAB).toMatch(/value === "messages" \|\|/);
  });
  it("invalid tabs still fall back safely; overview excludes messages", () => {
    expect(PAGE).toMatch(/resolveProfileTab\(sp\.tab, /);
    const overview = PAGE.slice(PAGE.indexOf('{activeTab === "overview"'), PAGE.indexOf('{activeTab === "messages"'));
    expect(overview).not.toMatch(/<PortalMessagesCard/);
  });
});
describe("2. Last Session carries cautions + next-visit context", () => {
  it("client page renders watch/plan via FromLastVisitForToday and per-area summaries", () => {
    // The Sessions card moved into SessionsTab, which page.tsx mounts with the same summaries.
    const SESSIONS_TAB = readFileSync("app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx", "utf8");
    expect(SESSIONS_TAB).toMatch(/buildLastSessionSummary\(\{ blocks, machineSetups, nextSessionNote: null \}\)/);
    expect(SESSIONS_TAB).toMatch(/<Fact label="Treatment areas"/);
    expect(SESSIONS_TAB).toMatch(/<FromLastVisitForToday[\s\S]{0,40}summary=\{preClientWatchPlan\}/);
    expect(PAGE).toMatch(/<SessionsTab[\s\S]*?preClientWatchPlan=\{preClientWatchPlan\}[\s\S]*?blocksBySession=\{blocksBySession\}/);
    expect(SUM).toMatch(/Watch:<\/span>/);
    expect(SUM).toMatch(/Plan:<\/span>/);
    expect(SUM).toMatch(/Tolerance/);
  });
});
describe("3. charting order + chips", () => {
  it("order: readings ... Client tolerance -> Treatment observations & skin response (PR #199: area-level For next visit is gone)", () => {
    const tol = FORM.indexOf('{isNewView ? "Tolerance" : "Client tolerance"}');
    const obs = FORM.indexOf("{OBSERVATIONS_RESPONSE_HEADING}");
    expect(tol).toBeGreaterThan(-1);
    expect(obs).toBeGreaterThan(tol);
    expect(FORM.indexOf(">For next visit<")).toBe(-1);
  });
  it("no reaction <select> remains; reactions are merged chips in the unified observations & skin response box", () => {
    expect(FORM).not.toMatch(/<select[\s\S]{0,200}reactionType/);
    expect(FORM).toMatch(/\{OBSERVATIONS_RESPONSE_HEADING\}/);
    expect(FORM).not.toMatch(/\{CLIENT_RESPONSE_HEADING\}/);
    const box = FORM.slice(FORM.indexOf("{OBSERVATIONS_RESPONSE_HEADING}"));
    expect(box).toMatch(/observationChipGroups\(MERGED_OBSERVATION_CHIPS\)\.map/);
    expect(box).toMatch(/isChipSelected\(draft\.observationChips, c\)/);
    expect(box).toMatch(/toggleFindingChip\(draft\.observationChips, c\)/);
    expect(FORM).not.toMatch(/REACTION_TYPES\.map/);
    expect(FORM).toMatch(
      /isChipSelected\([\s\S]{0,60}reactionTypeLabel\(draft\.reactionType as ReactionType\)/,
    );
  });
  it("legacy reaction notes stay visible; tolerance rating remains", () => {
    expect(FORM).toMatch(/\{draft\.reactionNotes\.trim\(\) !== "" && \(/);
    expect(FORM).toMatch(/TOLERANCE_OPTIONS\.map/);
  });
});
describe("4. session header", () => {
  it("no price UI; performer select remains", () => {
    expect(INFO).not.toMatch(/Add session price/);
    expect(INFO).not.toMatch(/\$0/);
    expect(INFO).toMatch(/performer/i);
  });
});
describe("5. Client information card", () => {
  it("one card holds contact, birthday and emergency contact with an Edit link", () => {
    const card = readFileSync("app/(app)/clients/[id]/_profile/ClientInformationPanel.tsx", "utf8");
    expect(card).toMatch(/title="Client information"/);
    expect(card).toMatch(/Emergency contact/);
    expect(card).toMatch(/address/);
    expect(card).toMatch(/\/clients\/\$\{clientId\}\/edit/);
    expect(PAGE).toMatch(/<ClientInformationPanel[\s\S]{0,800}<ClientBirthdayCard\s+variant="row"/);
  });
  it("overview order: pinned, remember, then the supporting column's caution before client information", () => {
    const o = PAGE.slice(PAGE.indexOf('{activeTab === "overview"'), PAGE.indexOf('{activeTab === "messages"'));
    const idx = [o.indexOf("{pinnedNotesCard}"), o.indexOf("<RememberToday"), o.indexOf("<ClinicalCautionBox"), o.indexOf("<ClientInformationPanel"), o.indexOf("<HealthFormsSummary")];
    for (let i = 1; i < idx.length; i++) expect(idx[i]).toBeGreaterThan(idx[i - 1]);
  });
});
