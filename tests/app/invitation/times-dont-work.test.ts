import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 0319 app wiring — SOURCE guards. Behaviour is proved in
// tests/db/waitlist-times-unsuitable.db.test.ts.

const ROOT = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const ACTIONS = read("app/invitation/[token]/actions.ts");
const LIB = read("lib/booking/waitlist-invitation.ts");
const FLAG = read("lib/waitlist/times-feedback.ts");

const action = (() => {
  const i = ACTIONS.indexOf("export async function timesDontWorkAction");
  const j = ACTIONS.indexOf("export async function bookInvitationSlotAction", i);
  return ACTIONS.slice(i, j > i ? j : undefined);
})();

describe("0319 times-don't-work wiring", () => {
  it("is off unless the flag is exactly '1'", () => {
    expect(FLAG).toMatch(/process\.env\.WAITLIST_TIMES_FEEDBACK === "1"/);
  });

  it("flag off performs no write: it returns the current offer before any command", () => {
    const off = action.indexOf("if (!waitlistTimesFeedbackEnabled()) return loadInvitationAction(rawToken);");
    expect(off).toBeGreaterThan(0);
    expect(off).toBeLessThan(action.indexOf("declineTimesUnsuitable("));
  });

  it("the kept-on-list confirmation is returned only on returned_to_waiting", () => {
    expect((action.match(/keptOnList: true/g) ?? []).length).toBe(1);
    const k = action.indexOf("keptOnList: true");
    const guard = action.lastIndexOf('out.kind === "returned_to_waiting"', k);
    expect(guard).toBeGreaterThan(0);
    expect(k - guard).toBeLessThan(120);
  });

  it("is throttled before any read, and refuses control characters in the app too", () => {
    expect(action.indexOf('slug: "invitation-times-feedback"')).toBeGreaterThan(0);
    expect(action.indexOf('slug: "invitation-times-feedback"')).toBeLessThan(action.indexOf("loadContext("));
    expect(action).toContain("\\u0000-\\u0008");
  });

  it("refuses line separators and invisible format characters in the app", () => {
    for (const u of ["\\u2028", "\\u2029", "\\u0085", "\\u00ad", "\\u061c", "\\u180e"]) expect(action).toContain(u);
  });

  it("never logs or echoes the recipient's text", () => {
    expect(action).not.toMatch(/console\.|logger|log\w*\(/);
    expect(action).not.toMatch(/note\s*[:,]\s*trimmed[^\n]*kind:/);
  });

  it("the wrapper fails closed and calls the 0319 command by name", () => {
    expect(LIB).toMatch(/rpc\("decline_waitlist_invitation_times_unsuitable"/);
    const w = LIB.slice(LIB.indexOf("export async function declineTimesUnsuitable"));
    expect(w).toMatch(/if \(error\) return \{ kind: "unavailable" \}/);
    expect(w).toMatch(/default:\s*return \{ kind: "unavailable" \}/);
  });

});
