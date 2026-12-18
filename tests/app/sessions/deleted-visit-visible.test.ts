import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// 0567 app half: an action on a deleted visit refuses before calling the database. The delete action alone still sees
// a deleted visit, so a retried delete gets the command's "already removed" answer instead of "Session not found."
const ROOT = path.resolve(__dirname, "../../..");
const SRC = readFileSync(path.join(ROOT, "app/(app)/clients/[id]/sessions/[sessionId]/actions.ts"), "utf8");
const helper = SRC.slice(SRC.indexOf("async function isSessionVisible("), SRC.indexOf('throw new Error("Session not found.")'));
const body = (name: string) => {
  const start = SRC.indexOf(`export async function ${name}(`);
  const next = SRC.indexOf("\nexport async function ", start + 1);
  return SRC.slice(start, next === -1 ? undefined : next);
};

describe("assertSessionVisible hides deleted visits", () => {
  it("filters deleted_at unless the caller asks to include deleted visits", () => {
    expect(helper).toMatch(/includeDeleted/);
    expect(helper).toMatch(/\.is\("deleted_at", null\)/);
  });
  it("only the delete action includes deleted visits", () => {
    const callers = [...SRC.matchAll(/(?:assertSessionVisible|isSessionVisible)\(([^)]*)\)/g)].map((m) => m[1]).filter((a) => !a.includes("studioId: string") && !a.includes("studioId, clientId, sessionId"));
    const including = callers.filter((a) => a.includes("includeDeleted"));
    expect(including).toEqual(["studio.id, clientId, sessionId, { includeDeleted: true }"]);
    expect(body("softDeleteSessionAction")).toContain("assertSessionVisible(studio.id, clientId, sessionId, { includeDeleted: true })");
  });
  it("actions with a result type return a handled refusal for a deleted visit instead of throwing", () => {
    for (const name of ["addElectrolysisEntryAction", "addLaserEntryAction", "updateNextSessionNoteAction", "updateSessionPerformerAction"]) {
      const b = body(name);
      expect(b, name).toContain("if (!(await isSessionVisible(studio.id, clientId, sessionId)))");
      expect(b, name).toContain("VISIT_DELETED_ERROR");
      expect(b, name).not.toContain("await assertSessionVisible(");
    }
  });
  it("the void price action keeps the throwing check", () => {
    expect(body("updateSessionPriceAction")).toContain("assertSessionVisible(studio.id, clientId, sessionId)");
  });
});

describe("0567 refusal reaches the practitioner as a safe message on either app", () => {
  it("the gate's one message is already in the session command error map", () => {
    const MAP = readFileSync(path.join(ROOT, "lib/sessions/session-command-errors.ts"), "utf8");
    expect(MAP).toContain('raised: "Session not found or not writable by this practitioner."');
    expect(MAP).toContain('raised: "This session has already been removed."');
  });
});
