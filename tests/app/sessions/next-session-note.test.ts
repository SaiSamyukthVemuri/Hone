import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../../..");
const SESSION_ACTIONS = readFileSync(
  path.join(ROOT, "app/(app)/clients/[id]/sessions/[sessionId]/actions.ts"),
  "utf8",
);
const SESSION_PAGE = readFileSync(
  path.join(ROOT, "app/(app)/clients/[id]/sessions/[sessionId]/page.tsx"),
  "utf8",
);
const NEW_SESSION_PAGE = readFileSync(
  path.join(ROOT, "app/(app)/clients/[id]/sessions/new/page.tsx"),
  "utf8",
);
const APPOINTMENT_PAGE = readFileSync(
  path.join(ROOT, "app/(app)/calendar/[id]/page.tsx"),
  "utf8",
);
function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}
describe("capture: updateNextSessionNoteAction", () => {
  const CODE = codeOnly(SESSION_ACTIONS);
  it("writes sessions.next_session_note through the studio-scoped command", () => {
    expect(CODE).toMatch(/rpc\("set_next_session_note"/);
    expect(CODE).toMatch(/p_session_id: sessionId/);
    expect(CODE).toMatch(/p_client_id: clientId/);
    expect(CODE).toMatch(/p_note: note/);
    const MIGRATION = readFileSync(
      "supabase/migrations/0167_session_write_commands.sql",
      "utf8",
    );
    expect(MIGRATION).toMatch(/set next_session_note = p_note/);
    expect(MIGRATION).toMatch(/and s\.studio_id = v_studio_id/);
  });
  it("verifies session visibility before writing", () => {
    const body = CODE.slice(
      CODE.indexOf("export async function updateNextSessionNoteAction"),
      CODE.indexOf("export async function updateSessionPerformerAction"),
    );
    const visIdx = body.indexOf("assertSessionVisible(studio.id, clientId, sessionId)");
    const writeIdx = body.indexOf('rpc("set_next_session_note"');
    expect(visIdx).toBeGreaterThan(-1);
    expect(writeIdx).toBeGreaterThan(visIdx);
  });
  it("empty input clears the note (nullableString)", () => {
    expect(CODE).toMatch(
      /const note = nullableString\(formData\.get\("next_session_note"\)\);/,
    );
  });
});
describe("capture surface: session detail page", () => {
  const NOTE_FORM = readFileSync(
    path.join(
      ROOT,
      "app/(app)/clients/[id]/sessions/[sessionId]/NextVisitNoteForm.tsx",
    ),
    "utf8",
  );
  it("renders the For next visit form bound to the action (renamed in PR #194)", () => {
    expect(SESSION_PAGE).toMatch(/>For next visit</);
    expect(SESSION_PAGE).toMatch(/action=\{updateNextSessionNoteAction\}/);
    expect(SESSION_PAGE).toMatch(
      /initialNote=\{session\.next_session_note \?\? ""\}/,
    );
  });
  it("the field is the ONE next-visit surface (PR #199 copy)", () => {
    expect(SESSION_PAGE).toMatch(
      /Anything to remember, watch, or do differently next time\./,
    );
    expect(NOTE_FORM).toMatch(/Upper lip: start lower and check sensitivity/);
  });
  it("PR #191: saving shows explicit saved / cleared / error feedback", () => {
    expect(NOTE_FORM).toMatch(/Saved just now\./);
    expect(NOTE_FORM).toMatch(/Note cleared\./);
    expect(NOTE_FORM).toMatch(/Unsaved changes/);
    expect(NOTE_FORM).toMatch(/role="alert"/);
    expect(NOTE_FORM).toMatch(/\{pending \? "Saving…" : "Save note"\}/);
  });
  it("PR #191: the action returns a result so failures surface in the form", () => {
    const CODE = codeOnly(SESSION_ACTIONS);
    expect(CODE).toMatch(/Promise<NextSessionNoteResult>/);
    expect(CODE).toMatch(
      /return \{ ok: false, error: "Could not save the note\. Try again\." \};/,
    );
    expect(CODE).toMatch(/return \{ ok: true, cleared: note === null \};/);
  });
});
describe("surfacing: the latest previous note appears when charting", () => {
  it("session detail queries the most recent PREVIOUS session with a note", () => {
    expect(codeOnly(SESSION_PAGE)).toMatch(/loadPreviousVisitNote\(\{[\s\S]*?before: session\.started_at/);
    const CODE = codeOnly(readFileSync(path.join(process.cwd(), "lib/sessions/previous-visit-note.ts"), "utf8"));
    expect(CODE).toMatch(
      /\.not\("next_session_note", "is", null\)\s*\n?\s*\.lt\("started_at", input\.before\)\s*\n?\s*\.order\("started_at", \{ ascending: false \}\)\s*\n?\s*\.order\("id", \{ ascending: false \}\)\s*\n?\s*\.limit\(/,
    );
  });
  it("renders the From last visit banner only when a note exists", () => {
    const box = readFileSync(path.join(ROOT, "app/(app)/clients/[id]/sessions/[sessionId]/LastVisitBox.tsx"), "utf8");
    expect(SESSION_PAGE).toMatch(/<LastVisitBox note=\{fromLastVisit\}/);
    expect(box).toMatch(/return note \? <FromLastVisitBand [^\n]*: null;/);
    expect(box).toMatch(/if \(!note && !details\) return null;/);
  });
  it("new-session page surfaces the previous note inside the context panel", () => {
    expect(NEW_SESSION_PAGE).toMatch(/Previous session context/);
    expect(NEW_SESSION_PAGE).toMatch(
      /<FromLastVisitForToday summary=\{previousSummary\} \/>/,
    );
  });
  it("new-session panel renders nothing for first-visit clients", () => {
    expect(NEW_SESSION_PAGE).toMatch(/\{previousSummary && previousMeta && \(/);
  });
  it("appointment detail card surfaces the note via the shared prep model", () => {
    expect(APPOINTMENT_PAGE).toMatch(
      /buildAppointmentPrepMemory\(\s*prepMemoryInputFromTreatment\(selected\),?\s*\)/,
    );
    expect(
      readFileSync(path.join(ROOT, "lib/sessions/appointment-prep-memory.ts"), "utf8"),
    ).toMatch(/next_session_note: selected\.session\.next_session_note \?\? null/);
    const CARD = readFileSync(
      path.join(ROOT, "components/appointment-prep-memory-card.tsx"),
      "utf8",
    );
    expect(CARD).toMatch(/notes\.forNextVisit/);
    const MODEL = readFileSync(
      path.join(ROOT, "lib/sessions/appointment-prep-memory.ts"),
      "utf8",
    );
    expect(MODEL).toMatch(/next_session_note: "For next visit"/);
  });
});
describe("shared helper usage (both context surfaces)", () => {
  it("BOTH surfaces select the last treatment through the ONE shared authority", () => {
    expect(NEW_SESSION_PAGE).toMatch(/loadLastChartedTreatment\(\{/);
    expect(APPOINTMENT_PAGE).toMatch(/loadLastChartedTreatmentForClient\(\{/);
    for (const page of [NEW_SESSION_PAGE, APPOINTMENT_PAGE]) {
      expect(page).toMatch(/from "@\/lib\/sessions\/last-treatment-loader"/);
    }
  });
  it("blocks are read with a narrow select scoped to studio, batched, deleted excluded", () => {
    const CODE = codeOnly(APPOINTMENT_PAGE);
    expect(CODE).not.toMatch(/\.from\("session_blocks"\)/);
    const LOADER = readFileSync(
      path.join(ROOT, "lib/sessions/last-treatment-loader.ts"),
      "utf8",
    );
    expect(LOADER).toMatch(
      /\.from\("session_blocks"\)[\s\S]{0,400}\.eq\("studio_id", studioId\)[\s\S]{0,120}\.in\(\s*"session_id",[\s\S]{0,160}\.is\("deleted_at", null\)/,
    );
  });
});
