import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { orderByRecency } from "@/lib/sessions/charted-session";
import { pickLastTreatment, pickNewestNonVoidSession } from "@/lib/sessions/clinical-summary";

// PR #199: Last Treatment + charting redundancy + client info cleanup.
//
// 1. The Sessions-tab top card shows the most recent CHARTED treatment
//    (never a newer empty session), labeled "Last treatment".
// 2. One "For next visit" surface: the per-area inputs are gone; the
//    session-level note is the single place to write next-visit
//    instructions. Old area-level caution data still round-trips.
// 3. One "Performed by" surface: the inline line under the session
//    title (with an Edit affordance); the separate card is gone.
// 4. "Detach from this plan" renders INSIDE the treatment plan card.
// 5. Client info shows Birthday as a plain row: no nested box, no
//    "Used only for practitioner reminders" helper, one Edit link.

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

const PAGE = read("app/(app)/clients/[id]/page.tsx");
const SESSION_PAGE = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/page.tsx",
);
const FORM = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx",
);
const NOTE_FORM = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/NextVisitNoteForm.tsx",
);
const PERFORMER_LINE = read("components/session-performer-line.tsx");
const BANNER = read("components/treatment-plan-banner.tsx");
const ATTACHMENT = read("components/treatment-plan-attachment.tsx");
const BIRTHDAY = read("components/client-birthday-card.tsx");
const SESSIONS_TAB = readFileSync("app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx", "utf8");
const SUMMARY = read("components/last-session-summary.tsx");

// ---------------------------------------------------------------------------
// 1. Last treatment selection (pure helper, behavioral)
// ---------------------------------------------------------------------------

type Candidate = {
  id: string;
  started_at: string;
  record_status: string | null;
  electrolysis_entries: ReadonlyArray<unknown>;
  laser_entries: ReadonlyArray<unknown>;
};

// F3: `started_at` is now REQUIRED and is what establishes order. These fixtures
// used to encode "newest" by array position alone, which is precisely the
// assumption the selector no longer makes — it sorts by the shared recency rule
// itself, so a caller cannot decide the winner by handing rows over in a
// particular sequence.
function session(
  id: string,
  opts: { electro?: number; laser?: number; at?: string } = {},
): Candidate {
  return {
    id,
    started_at: opts.at ?? "2026-01-01T10:00:00Z",
    record_status: "draft",
    electrolysis_entries: Array.from({ length: opts.electro ?? 0 }, () => ({})),
    laser_entries: Array.from({ length: opts.laser ?? 0 }, () => ({})),
  };
}

const NEWER = "2026-03-10T10:00:00Z";
const OLDER = "2026-01-10T10:00:00Z";

describe("pickLastTreatment: most recent session with actual treatment details", () => {
  it("newest session has no entries/areas; the older charted session wins", () => {
    const newestEmpty = session("new", { at: NEWER });
    const olderCharted = session("old", { at: OLDER });
    const blocks = new Map([["old", [{}, {}]]]);
    expect(pickLastTreatment([newestEmpty, olderCharted], blocks)).toBe(
      olderCharted,
    );
  });

  it("newest session has treatment areas; it wins", () => {
    const newest = session("new", { at: NEWER });
    const older = session("old", { at: OLDER });
    const blocks = new Map([
      ["new", [{}]],
      ["old", [{}]],
    ]);
    expect(pickLastTreatment([newest, older], blocks)).toBe(newest);
  });

  it("no charted sessions at all returns null (empty state)", () => {
    expect(
      pickLastTreatment(
        [session("a", { at: NEWER }), session("b", { at: OLDER })],
        new Map(),
      ),
    ).toBeNull();
  });

  it("legacy sessions qualify via raw electrolysis/laser entries", () => {
    const newestEmpty = session("new", { at: NEWER });
    const legacyElectro = session("e", { electro: 3, at: OLDER });
    expect(pickLastTreatment([newestEmpty, legacyElectro], new Map())).toBe(
      legacyElectro,
    );
    const legacyLaser = session("l", { laser: 1, at: OLDER });
    expect(pickLastTreatment([newestEmpty, legacyLaser], new Map())).toBe(
      legacyLaser,
    );
  });

  it("an empty blocks list does not count as charted", () => {
    const newest = session("new", { at: NEWER });
    const older = session("old", { electro: 1, at: OLDER });
    const blocks = new Map([["new", [] as ReadonlyArray<unknown>]]);
    expect(pickLastTreatment([newest, older], blocks)).toBe(older);
  });
});

describe("Last treatment card (Sessions tab)", () => {
  it("the heading is Last treatment and the page wires the helper", () => {
    // Approved design (Hone-Clients-Phase-1) titles the Sessions card "Last charted treatment";
    // the card now lives in SessionsTab. It must still never regress to "Last session".
    expect(SESSIONS_TAB).toMatch(/>Last charted treatment<\/h2>/);
    expect(SESSIONS_TAB).not.toMatch(/>Last session<\/h2>/);
    expect(PAGE).not.toMatch(/>Last session<\/h2>/);
    expect(PAGE).toMatch(/pickLastTreatment\(recentSessions, blocksBySession\)/);
  });

  it("blocks are read across the recent sessions, not just sessions[0]", () => {
    expect(PAGE).toMatch(/\.in\(\s*"session_id",\s*recentSessions\.map/);
  });

  it("a newer uncharted session is called out, not allowed to blank the card", () => {
    expect(SESSIONS_TAB).toMatch(/Most recent charted treatment/);
    expect(PAGE).toMatch(/const newestSession = pickNewestNonVoidSession\(sessionsByRecency\)/);
    expect(SESSIONS_TAB).toMatch(/lastTreatment\.id !== newestSessionId/);
    expect(PAGE).toMatch(/newestSessionId=\{newestSession\?\.id \?\? null\}/);
    for (const src of [PAGE, SESSIONS_TAB]) expect(src).not.toMatch(/lastTreatment\??\.id [!=]== sessions\[0\]\?\.id/);
  });

  it("a newer void row never announces an uncharted visit, but a live empty draft does", () => {
    const treated = session("treated", { at: OLDER });
    const newer = session("newer", { at: NEWER });
    const voided = { ...newer, record_status: "void" };
    expect(pickNewestNonVoidSession([treated, voided])?.id).toBe("treated");
    // Old raw-row comparison would show the banner for this same void fixture.
    expect(orderByRecency([treated, voided])[0]?.id).toBe("newer");
    expect(pickNewestNonVoidSession([treated, newer])?.id).toBe("newer");
    expect(pickNewestNonVoidSession([voided])).toBeUndefined();
    expect(pickNewestNonVoidSession([{ ...treated, record_status: "finalized" }])?.id).toBe("treated");
  });

  it("empty state says no charted treatments yet; 'No entries logged' is gone", () => {
    expect(SESSIONS_TAB).toMatch(/No charted treatments yet\./);
    for (const src of [PAGE, SESSIONS_TAB]) expect(src).not.toMatch(/No entries logged/);
  });

  it("the card shows date, modality, performer, per-area summary, watch/plan, and Open", () => {
    expect(SESSIONS_TAB).toMatch(/formatStudioDateTime\(lastTreatment\.started_at, timeZone\)/);
    expect(SESSIONS_TAB).toMatch(/\{lastTreatment\.modality\}/);
    expect(SESSIONS_TAB).toMatch(/\{lastTreatmentPerformer && /);
    expect(PAGE).toMatch(/lastTreatmentPerformer=\{lastTreatmentPerformer\}/);
    expect(SESSIONS_TAB).toMatch(/<AreaSummaries summary=\{lastTreatmentSummary\}/);
    expect(SESSIONS_TAB).toMatch(
      /<FromLastVisitForToday[\s\S]{0,40}summary=\{preClientWatchPlan\}/,
    );
    expect(SESSIONS_TAB).toMatch(
      /href=\{`\/clients\/\$\{clientId\}\/sessions\/\$\{lastTreatment\.id\}`\}/,
    );
    expect(PAGE).toMatch(/<SessionsTab[\s\S]*?clientId=\{client\.id\}/);
    // Settings / Probe / Tolerance / Watch / Plan all come from the
    // shared summary components the card renders.
    expect(SUMMARY).toMatch(/Settings/);
    expect(SUMMARY).toMatch(/Probe/);
    expect(SUMMARY).toMatch(/Tolerance/);
    expect(SUMMARY).toMatch(/Watch:<\/span>/);
    expect(SUMMARY).toMatch(/Plan:<\/span>/);
  });
});

// ---------------------------------------------------------------------------
// 2. One "For next visit" surface
// ---------------------------------------------------------------------------

describe("For next visit consolidation", () => {
  it("the treatment-area form no longer renders an area-level For next visit section", () => {
    expect(FORM.indexOf(">For next visit<")).toBe(-1);
  });

  it("the treatment-area form no longer renders the caution checkbox", () => {
    expect(FORM).not.toMatch(/type="checkbox"[\s\S]{0,120}cautionForNextSession/);
    expect(FORM).not.toMatch(/Caution for next session/);
  });

  it("saved area-level caution data still loads and saves back unchanged", () => {
    expect(FORM).toMatch(
      /cautionForNextSession: block\.caution_for_next_session \?\? false/,
    );
    expect(FORM).toMatch(/cautionNote: block\.caution_note \?\? ""/);
    expect(FORM).toMatch(
      /cautionForNextSession: draft\.cautionForNextSession/,
    );
    expect(FORM).toMatch(/cautionNote: draft\.cautionNote\.trim\(\) \|\| null/);
  });

  it("old caution data still renders read-only via the From last visit watch lines", () => {
    const SUMMARY_HELPER = read("lib/sessions/clinical-summary.ts");
    expect(SUMMARY_HELPER).toMatch(/caution_for_next_session/);
    expect(SUMMARY_HELPER).toMatch(/watchLines/);
  });

  it("the session-level For next visit section renders exactly once with the new copy", () => {
    expect(
      SESSION_PAGE.match(/>For next visit<\/h2>/g)?.length,
    ).toBe(1);
    expect(SESSION_PAGE).toMatch(
      /Anything to remember, watch, or do differently next time\./,
    );
    expect(NOTE_FORM).toMatch(
      /e\.g\. Upper lip: start lower and check sensitivity\. Chin: continue same settings\./,
    );
  });
});

// ---------------------------------------------------------------------------
// 3. One "Performed by" surface
// ---------------------------------------------------------------------------

describe("Performed by appears once on the session page", () => {
  it("the session page renders the inline performer line and no separate card", () => {
    expect(SESSION_PAGE.match(/<SessionPerformerLine/g)?.length).toBe(1);
    expect(SESSION_PAGE).not.toMatch(/SessionInfoCard/);
    expect(SESSION_PAGE).not.toMatch(/Performed by \{performerName\}/);
  });

  it("the line shows the performer and an Edit affordance backed by the same action", () => {
    expect(PERFORMER_LINE).toMatch(/Performed by/);
    expect(PERFORMER_LINE).toMatch(/>\s*Edit\s*</);
    expect(PERFORMER_LINE).toMatch(/updatePerformerAction/);
    expect(SESSION_PAGE).toMatch(
      /updatePerformerAction=\{updateSessionPerformerAction\}/,
    );
  });

  it("the old separate card component is gone from the repo", () => {
    expect(() => read("components/session-info-card.tsx")).toThrow();
  });
});

// ---------------------------------------------------------------------------
// 4. Detach lives inside the treatment plan card
// ---------------------------------------------------------------------------

describe("Detach from this plan lives inside the plan card", () => {
  it("the banner accepts a detachSlot and renders it inside its section", () => {
    expect(BANNER).toMatch(/detachSlot\?: ReactNode/);
    expect(BANNER).toMatch(/\{detachSlot && <div className="mt-2">\{detachSlot\}<\/div>\}/);
  });

  it("the session page passes the attachment widget into the banner when attached", () => {
    expect(SESSION_PAGE).toMatch(/detachSlot=\{\s*<TreatmentPlanAttachment/);
  });

  it("the detach affordance no longer floats right/outside the card", () => {
    expect(ATTACHMENT).toMatch(/Detach from this plan/);
    expect(ATTACHMENT).not.toMatch(/-mt-1 flex flex-col items-end/);
  });
});

// ---------------------------------------------------------------------------
// 5. Client info: birthday as a plain row
// ---------------------------------------------------------------------------

describe("Client info birthday row", () => {
  it("no nested card/box: the birthday section has no border of its own", () => {
    expect(BIRTHDAY).not.toMatch(/rounded-lg border/);
  });

  it("the reminders helper text is gone", () => {
    expect(BIRTHDAY).not.toMatch(/Used only for practitioner reminders/);
  });

  it("birthday and emergency contact are sibling rows in Client information; address sits with the contact lines", () => {
    const INFO = readFileSync("app/(app)/clients/[id]/_profile/ClientInformationPanel.tsx", "utf8");
    const call = PAGE.slice(PAGE.indexOf("<ClientInformationPanel"), PAGE.indexOf("<HealthFormsSummary"));
    expect(call).toMatch(/<ClientBirthdayCard\s+variant="row"/);
    expect(INFO.indexOf("{birthday}")).toBeGreaterThan(-1);
    expect(INFO.indexOf("Emergency contact")).toBeGreaterThan(INFO.indexOf("{birthday}"));
    expect(INFO.indexOf("address")).toBeGreaterThan(-1);
    expect(BIRTHDAY).toMatch(/<dt className="text-fg-muted">Birthday<\/dt>/);
  });

  it("one Edit affordance for the card; the row keeps no inline editor", () => {
    const INFO = readFileSync("app/(app)/clients/[id]/_profile/ClientInformationPanel.tsx", "utf8");
    expect(INFO).toMatch(/\/clients\/\$\{clientId\}\/edit/);
    expect(BIRTHDAY).not.toMatch(/<form/);
    expect(BIRTHDAY).not.toMatch(/birthday_year/);
    expect(BIRTHDAY).toMatch(/realYear/);
  });

  it("overview order holds: pinned notes, then the caution, then client information, then consultation", () => {
    const overview = PAGE.slice(
      PAGE.indexOf('{activeTab === "overview"'),
      PAGE.indexOf('{activeTab === "messages"'),
    );
    const at = ["{pinnedNotesCard}", "<ClinicalCautionBox", "<ClientInformationPanel", "<ClinicalNotesSummary"].map((m) => overview.indexOf(m));
    expect(at[0]).toBeGreaterThan(-1);
    for (let k = 1; k < at.length; k++) expect(at[k]).toBeGreaterThan(at[k - 1]!);
  });
});


describe("latest-session banner uses shared recency", () => {
  it("does not invent an uncharted newer session from a tied charted row", () => {
    const a = session("a", { electro: 1 });
    const b = session("b", { electro: 1 });
    for (const rows of [[a, b], [b, a]]) {
      expect(pickLastTreatment(rows, new Map())?.id).toBe(orderByRecency(rows)[0]?.id);
    }
  });

  it("still distinguishes a genuinely newer empty session", () => {
    const charted = session("a", { electro: 1 });
    const empty = session("b", { at: "2026-01-02T10:00:00Z" });
    const rows = [charted, empty];
    expect(pickLastTreatment(rows, new Map())?.id).toBe("a");
    expect(orderByRecency(rows)[0]?.id).toBe("b");
  });
});


describe("profile candidate bounds follow shared recency", () => {
  it("sorts before taking the bounded window and keeps the block-read windows nested", () => {
    expect(PAGE).toMatch(/const sessionsByRecency = orderByRecency\(sessions\)/);
    expect(PAGE).toMatch(/const recentSessions = sessionsByRecency\.slice\(0, 25\)/);
    expect(PAGE).toMatch(/sessionsByRecency\.slice\(0, 200\)\.map/);
  });

  it("keeps the greater-ID charted winner at the 25/26 boundary in either query order", () => {
    const newerEmpty = Array.from({ length: 24 }, (_, i) => session(`empty-${i}`, { at: "2026-02-01T10:00:00Z" }));
    const a = session("a", { electro: 1 });
    const b = session("b", { electro: 1 });
    const retiredWindow = [...newerEmpty, a, b].slice(0, 25);
    expect(pickLastTreatment(retiredWindow, new Map())?.id).toBe("a");
    for (const tied of [[a, b], [b, a]]) {
      const ordered = orderByRecency([...newerEmpty, ...tied]);
      const candidates = ordered.slice(0, 25);
      expect(pickLastTreatment(candidates, new Map())?.id).toBe("b");
      expect(candidates.map((s) => s.id)).toContain("b");
      expect(candidates.every((s) => ordered.slice(0, 200).includes(s))).toBe(true);
    }
  });
});
