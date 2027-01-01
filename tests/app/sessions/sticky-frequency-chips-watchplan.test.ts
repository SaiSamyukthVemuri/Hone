import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pickPreClientWatchPlanSource } from "@/lib/sessions/clinical-summary";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const FORM = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx",
);
const ACTIONS = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
);
const SNAPSHOT = read("lib/sessions/treatment-setup-snapshot.ts");
const VIEW = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view.tsx",
);
const SESSION_PAGE = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/page.tsx",
);
const CLIENT_PAGE = read("app/(app)/clients/[id]/page.tsx");
const MIGRATION = read(
  "supabase/migrations/0084_practitioner_default_machine_frequency.sql",
);
describe("machine frequency: tap toggle with a sticky last-used default", () => {
  it("renders as a tap-friendly two-value toggle (no free text input)", () => {
    const region = FORM.slice(
      FORM.indexOf(">Machine frequency<"),
      FORM.indexOf(">Probe<"),
    );
    expect(region).toMatch(/MACHINE_FREQUENCIES\.map/);
    expect(region).toMatch(/type="button"/);
    expect(region).toMatch(/px-4 py-2/);
    expect(region).not.toMatch(/<input/);
  });
  it("the allowed values are exactly the schema's two frequencies", () => {
    const constants = read("lib/constants.ts");
    expect(constants).toMatch(/"13\.56 MHz",\s*\n\s*"27\.12 MHz",/);
    expect(MIGRATION).toMatch(/in \('13\.56 MHz','27\.12 MHz'\)/);
  });
  it("NEW treatment-area drafts seed from the practitioner's sticky default", () => {
    expect(SESSION_PAGE).toMatch(
      /defaultMachineFrequency=\{practitioner\.default_machine_frequency \?\? null\}/,
    );
    expect(VIEW).toMatch(/defaultMachineFrequency=\{defaultMachineFrequency \?\? null\}/);
    expect(FORM).toMatch(
      /machineFrequency: defaultMachineFrequency\?\.trim\(\) \|\| ""/,
    );
  });
  it("saving a treatment area remembers the value as the new default (both save paths)", () => {
    expect(ACTIONS).toMatch(/async function rememberMachineFrequencyDefault/);
    expect(ACTIONS).toMatch(
      /frequency !== "13\.56 MHz" && frequency !== "27\.12 MHz"/,
    );
    expect(
      ACTIONS.match(/await rememberMachineFrequencyDefault\(/g)?.length,
    ).toBe(2);
    expect(ACTIONS).toMatch(/set_own_default_machine_frequency/);
    expect(ACTIONS).not.toMatch(/createAdminClient/);
  });
  it("changing the toggle still updates the draft and the save payload", () => {
    expect(FORM).toMatch(/update\("machineFrequency", selected \? "" : \(f as string\)\)/);
    expect(FORM).toMatch(/machineFrequency: \(draft\.machineFrequency \|\| null\) as/);
  });
  it("existing saved values and null/legacy records still render safely", () => {
    expect(FORM).toMatch(/machineFrequency: block\.machine_frequency \?\? ""/);
  });
  it("copy-settings still carries machine frequency (in-form, via the shared contract)", () => {
    expect(FORM).toMatch(/buildTreatmentSetupDraftPatch\(source, firstEntry, linkable\)/);
    expect(SNAPSHOT).toMatch(/machineFrequency: block\.machine_frequency \?\? ""/);
    expect(ACTIONS).toMatch(/copyPreviousSessionAreasAction/);
    expect(ACTIONS).toMatch(/temporarily unavailable/);
  });
  it("migration 0084 is additive and nullable (no backfill, old rows unaffected)", () => {
    expect(MIGRATION).toMatch(
      /add column if not exists default_machine_frequency text/,
    );
    expect(MIGRATION).toMatch(/default_machine_frequency is null/);
    expect(MIGRATION).not.toMatch(/not null/i);
    expect(MIGRATION).not.toMatch(/update public\./);
    expect(MIGRATION).not.toMatch(/drop column/);
  });
});
describe("merged observation & reaction chips render consistently", () => {
  const box = FORM.slice(
    FORM.indexOf("{OBSERVATIONS_RESPONSE_HEADING}"),
    FORM.indexOf("save-treatment-area"),
  );
  it("every merged chip (including reaction labels) renders with a leading + when unselected, except in the New view", () => {
    expect(box).toMatch(/observationChipGroups\(MERGED_OBSERVATION_CHIPS\)\.map/);
    expect(box).toMatch(/selected \|\| isNewView \? c : `\+ \$\{c\}`/);
    expect(FORM).not.toMatch(/\+ \{reactionTypeLabel\(r\)\}/);
  });
  it("no bare reaction chip renders outside the unified multi-select box", () => {
    expect(FORM).not.toMatch(/REACTION_TYPES\.map/);
    expect(FORM).not.toMatch(/reactionTypeLabel\(r\)/);
  });
  it("selection is a MULTI-select toggle on observationChips (reaction folded in), not single-select on reaction_type", () => {
    expect(box).toMatch(/aria-pressed=\{selected\}/);
    expect(box).toMatch(
      /update\("observationChips", toggleFindingChip\(draft\.observationChips, c\)\)/,
    );
    expect(FORM).not.toMatch(/aria-pressed=\{draft\.reactionType === r\}/);
    expect(FORM).not.toMatch(
      /update\("reactionType", draft\.reactionType === r \? "" : r\)/,
    );
    expect(FORM).not.toMatch(/<select[\s\S]{0,200}reactionType/);
  });
});
type Candidate = {
  id: string;
  started_at: string;
  record_status: string | null;
  next_session_note?: string | null;
};
const NEWER = "2026-03-10T10:00:00Z";
const OLDER = "2026-01-10T10:00:00Z";
function blocksMap(
  entries: Array<[string, Array<{ caution_for_next_session: boolean; caution_note: string | null }>]>,
) {
  return new Map(entries);
}
describe("pickPreClientWatchPlanSource", () => {
  it("a newer charted session WITHOUT notes does not hide older guidance", () => {
    const newerCharted: Candidate = {
      id: "new",
      started_at: NEWER,
      record_status: "draft",
      next_session_note: null,
    };
    const olderWithNote: Candidate = {
      id: "old",
      started_at: OLDER,
      record_status: "draft",
      next_session_note: "Start lower on upper lip.",
    };
    expect(
      pickPreClientWatchPlanSource([newerCharted, olderWithNote], blocksMap([])),
    ).toBe(olderWithNote);
  });
  it("the newest session WITH a note wins over older ones", () => {
    const a: Candidate = {
      id: "a",
      started_at: NEWER,
      record_status: "draft",
      next_session_note: "newest plan",
    };
    const b: Candidate = {
      id: "b",
      started_at: OLDER,
      record_status: "draft",
      next_session_note: "older plan",
    };
    expect(pickPreClientWatchPlanSource([a, b], blocksMap([]))).toBe(a);
  });
  it("area-level caution data qualifies a session even without a note", () => {
    const newerEmpty: Candidate = {
      id: "new",
      started_at: NEWER,
      record_status: "draft",
      next_session_note: null,
    };
    const olderCaution: Candidate = {
      id: "old",
      started_at: OLDER,
      record_status: "draft",
      next_session_note: null,
    };
    const map = blocksMap([
      ["old", [{ caution_for_next_session: true, caution_note: null }]],
    ]);
    expect(pickPreClientWatchPlanSource([newerEmpty, olderCaution], map)).toBe(
      olderCaution,
    );
  });
  it("whitespace-only notes do not qualify; no content anywhere returns null", () => {
    const a: Candidate = {
      id: "a",
      started_at: NEWER,
      record_status: "draft",
      next_session_note: "   ",
    };
    const b: Candidate = {
      id: "b",
      started_at: OLDER,
      record_status: "draft",
      next_session_note: null,
    };
    expect(pickPreClientWatchPlanSource([a, b], blocksMap([]))).toBeNull();
  });
});
describe("Sessions tab wiring", () => {
  it("the reminder renders the pre-client context once before the treatment timeline", () => {
    // The Sessions tab body moved into SessionsTab; page.tsx mounts it with the pre-client plan.
    const tab = readFileSync("app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx", "utf8");
    expect(CLIENT_PAGE).toMatch(/\{sessionTimeline && \(\s*<SessionsTab[\s\S]*?preClientWatchPlan=\{preClientWatchPlan\}/);
    expect(CLIENT_PAGE.match(/<FromLastVisitForToday/g) ?? []).toHaveLength(0);
    expect(CLIENT_PAGE).toMatch(
      /pickPreClientWatchPlanSource\(\s*\n?\s*recentSessions/,
    );
    expect(tab).toMatch(
      /<FromLastVisitForToday summary=\{preClientWatchPlan\} \/>/,
    );
    expect(tab.match(/<FromLastVisitForToday/g)?.length).toBe(1);
    expect(tab).toMatch(/hasFromLastVisitContent\(preClientWatchPlan\)/);
    expect(tab.indexOf("<FromLastVisitForToday")).toBeLessThan(tab.indexOf('data-testid="sessions-treatment-timeline"'));
  });
});
