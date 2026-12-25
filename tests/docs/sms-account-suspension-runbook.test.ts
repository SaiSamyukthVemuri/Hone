import { describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-allowlist");
import { readFileSync } from "node:fs";
import { parseSmsStudioAllowlist, sharedSenderPermission, studioMaySendSms } from "@/lib/sms/studio-allowlist";

const RUNBOOK = readFileSync("docs/runbooks/sms-account-suspension.md", "utf8");
const ALL_ZERO = "00000000-0000-0000-0000-000000000000";
const STUDIO = "3f2a1c4e-8b7d-4e6f-9a0b-1c2d3e4f5a6b";

describe("the suspension runbook's shared-number stop", () => {
  it("never tells an operator to empty or unset the allowlist to stop texts", () => {
    const flat = RUNBOOK.replace(/\s+/g, " ");
    expect(flat).not.toMatch(/HONE_SMS_STUDIO_ALLOWLIST`? to (empty|""|nothing)/i);
    expect(flat).not.toMatch(/(emptying|empty) the (allow)?list(,)? stops/i);
    expect(flat).not.toMatch(/(?<!empty or )unset `?HONE_SMS_STUDIO_ALLOWLIST`? to stop/i);
    expect(flat).toContain(`set \`HONE_SMS_STUDIO_ALLOWLIST\` to \`${ALL_ZERO}\``);
    expect(flat).toContain("Never empty or unset `HONE_SMS_STUDIO_ALLOWLIST` to stop texts.");
  });
  it("the all-zero value it names is a well-formed list that stops the listed studios, and it says that a Canadian studio off the list needs a pause", () => {
    const env = { HONE_SMS_STUDIO_ALLOWLIST: ALL_ZERO };
    expect(parseSmsStudioAllowlist(ALL_ZERO)).toMatchObject({ ok: true });
    expect(sharedSenderPermission(STUDIO, env)).toBe("not_listed");
    expect(studioMaySendSms(STUDIO, env)).toBe(false);
    expect(RUNBOOK.replace(/\s+/g, " ")).toContain("a Canadian studio that is not on the list keeps texting until it is paused, or the shared number is closed, at `/admin/texting`.");
  });
  it("says what unset means for each gate: with the shared-sender change (HON-93) unset lists nobody, and the rule of 0663 goes on", () => {
    const flat = RUNBOOK.replace(/\s+/g, " ");
    expect(flat).not.toMatch(/unset or malformed means no studio is on the list/i);
    expect(flat).toContain("since the shared-sender change (HON-93), malformed refuses every studio; unset or empty puts no studio on the list. A Canadian studio that is not on the list keeps texting until it is paused (2a), or the shared number is closed for all of them, at `/admin/texting`.");
    expect(flat).toContain("unset, empty or malformed means no studio is on the list");
  });
  it("waitlist STOP is per number, like every other text", () => {
    const flat = RUNBOOK.replace(/\s+/g, " ");
    expect(flat).not.toMatch(/stops? (them|waitlist texts) from every studio/i);
    expect(flat).toContain("Waitlist texts follow the same rule: a STOP stops them from that number only");
  });
  it("why the runbook avoids empty: with the shared-sender change (HON-93) unset or empty lists nobody, but fails the production build", () => {
    expect(sharedSenderPermission(STUDIO, {})).toBe("unset");
    expect(sharedSenderPermission(STUDIO, { HONE_SMS_STUDIO_ALLOWLIST: "" })).toBe("unset");
    expect(RUNBOOK.replace(/\s+/g, " ")).toContain("the production build gate (`shared-sms-number-env` in `scripts/check-production-env-gates.mjs`) then fails the next production build");
  });
});
