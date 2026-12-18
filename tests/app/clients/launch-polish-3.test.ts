import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const PAGE = read("app/(app)/clients/[id]/page.tsx");
const FORM = read("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx");
const INFO = read("components/session-performer-line.tsx");
const TABBAR = read("lib/clients/profile-tabs.ts");
const CAL = read("app/(app)/calendar/page.tsx");
const DAY = read("app/(app)/calendar/DayColumn.tsx");
describe("3. The treatment timeline shows per-area settings", () => {
  it("uses the recorded clinical summary for settings, probes and tolerance on each chart row", () => {
    const tab = readFileSync("app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx", "utf8");
    expect(tab).toMatch(/buildLastSessionSummary\(\{ blocks, machineSetups, nextSessionNote: null \}\)/);
    expect(tab).toMatch(/area\.settingsLine, area\.probeLine/);
    expect(tab).toMatch(/area\.toleranceLine, area\.reactionLine/);
    expect(PAGE).toMatch(/<SessionsTab[\s\S]*?blocksBySession=\{blocksBySession\}/);
    const SUM = read("components/last-session-summary.tsx");
    expect(SUM).toMatch(/Settings/);
    expect(SUM).toMatch(/Probe/);
    expect(SUM).toMatch(/Tolerance/);
  });
});
describe("4. one free-text box in charting", () => {
  it("Treatment observations & skin response box appears once; tolerance remains (PR #199: per-area for-next-visit is gone)", () => {
    expect(FORM.match(/\{OBSERVATIONS_RESPONSE_HEADING\}/g)?.length).toBe(1);
    expect(FORM).not.toMatch(/\{TREATMENT_OBSERVATIONS_HEADING\}/);
    expect(FORM).not.toMatch(/\{CLIENT_RESPONSE_HEADING\}/);
    expect(FORM).toMatch(/Client tolerance/);
    expect(FORM.indexOf(">For next visit<")).toBe(-1);
  });
});
describe("5. session price display", () => {
  it("PR #198: no price UI at all in the session header", () => {
    expect(INFO).not.toMatch(/Add session price/);
    expect(INFO).not.toMatch(/Price paid/);
    expect(INFO).toMatch(/Performed by|performer/i);
  });
  it("custom pricing remains on the client profile", () => {
    expect(PAGE).toMatch(/AddPricingForm|client_pricing|Pricing/);
  });
});
describe("6. Messages tab", () => {
  it("tab exists; overview has no messages; tab renders the card", () => {
    expect(TABBAR).toMatch(/\{ value: "messages", label: "Messages" \}/);
    const overview = PAGE.slice(PAGE.indexOf('{activeTab === "overview"'), PAGE.indexOf('{activeTab === "messages"'));
    expect(overview).not.toMatch(/<PortalMessagesCard/);
    expect(PAGE).not.toMatch(/<PortalMessagesCard/);
    const messagesBlock = PAGE.slice(PAGE.indexOf('{activeTab === "messages"'));
    expect(messagesBlock).toMatch(/^\{activeTab === "messages" && \(\s*<MessagesTab/);
    const tab = readFileSync("app/(app)/clients/[id]/_profile/tabs/MessagesTab.tsx", "utf8");
    expect(tab).toMatch(/<PortalMessagesCard \{\.\.\.portalMessages\} \/>/);
  });
});
describe("7. overview order", () => {
  it("pinned notes, then the allergy caution, then consultation & skin", () => {
    const o = PAGE.slice(PAGE.indexOf('{activeTab === "overview"'), PAGE.indexOf('{activeTab === "messages"'));
    const pinned = o.indexOf("{pinnedNotesCard}");
    const allergies = o.indexOf("<ClinicalCautionBox text={client.allergies}");
    const skin = o.indexOf("<ClinicalNotesSummary");
    expect(pinned).toBeGreaterThan(-1);
    expect(allergies).toBeGreaterThan(pinned);
    expect(skin).toBeGreaterThan(allergies);
  });
});
describe("8. calendar day separation", () => {
  it("stronger vertical separators + strong today tint retained", () => {
    expect(CAL).toMatch(/border-l border-neutral-300/);
    // The column frame (separator included) moved, unchanged, into the shared grid that DayColumn renders through.
    expect(DAY).toMatch(/<CalendarColumnFrame\b/);
    expect(read("components/calendar/time-grid.tsx")).toMatch(/border-l border-neutral-300/);
    expect(CAL).toMatch(/border-t-sky-600 bg-sky-200/);
  });
});
