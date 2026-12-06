import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

import { rescheduleBlockedReason } from "@/app/reschedule/[token]/RescheduleForm";

const read = (p: string) => readFileSync(p, "utf8");
const code = (p: string) =>
  read(p)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const FORM = code("app/reschedule/[token]/RescheduleForm.tsx");

describe("UI-03: the reason is derived from the gate, not restated beside it", () => {
  it("blockedReason is the single source, and the button consumes it", () => {
    expect(FORM).toMatch(/const blockedReason = rescheduleBlockedReason\(\{/);
    expect(FORM).toMatch(/export function rescheduleBlockedReason\(/);
    expect(FORM).toMatch(/disabled=\{blockedReason !== null \|\| submitting\}/);
  });

  it("THE GATE IS UNCHANGED — proved against the SHIPPED predicate", () => {
    const before = (p: boolean, r: boolean, a: boolean, s2: boolean) =>
      !p || s2 || (r && !a);
    const after = (p: boolean, r: boolean, a: boolean, s2: boolean) =>
      rescheduleBlockedReason({
        picked: p,
        requiresAcknowledgement: r,
        acknowledged: a,
      }) !== null || s2;

    const bools = [false, true];
    for (const p of bools)
      for (const r of bools)
        for (const a of bools)
          for (const s2 of bools)
            expect(
              after(p, r, a, s2),
              `picked=${p} requiresAck=${r} acknowledged=${a} submitting=${s2}`,
            ).toBe(before(p, r, a, s2));
  });

  it("the predicate returns the RIGHT reason, not merely a non-null one", () => {
    expect(
      rescheduleBlockedReason({ picked: false, requiresAcknowledgement: false, acknowledged: false }),
    ).toBe("Pick a time first.");
    expect(
      rescheduleBlockedReason({ picked: true, requiresAcknowledgement: true, acknowledged: false }),
    ).toBe("Please review and acknowledge the appointment policies before rescheduling.");
    expect(
      rescheduleBlockedReason({ picked: true, requiresAcknowledgement: true, acknowledged: true }),
    ).toBeNull();
    expect(
      rescheduleBlockedReason({ picked: true, requiresAcknowledgement: false, acknowledged: false }),
    ).toBeNull();
    expect(
      rescheduleBlockedReason({ picked: false, requiresAcknowledgement: true, acknowledged: false }),
    ).toBe("Pick a time first.");
  });

  it("reuses the copy that already existed — no new product wording", () => {
    expect(FORM).toContain('"Pick a time first."');
    expect(FORM).toContain(
      '"Please review and acknowledge the appointment policies before rescheduling."',
    );
    expect(FORM).toMatch(/if \(!picked\) \{\s*setError\("Pick a time first\."\);/);
  });

  it("the hint is tied to the control by one shared id constant", () => {
    expect(FORM).toMatch(/const BLOCKED_HINT_ID = "reschedule-submit-blocked";/);
    expect(FORM).toMatch(/aria-describedby=\{blockedReason \? BLOCKED_HINT_ID : undefined\}/);
    expect(FORM).toMatch(/<p id=\{BLOCKED_HINT_ID\}/);
    expect(FORM.match(/"reschedule-submit-blocked"/g)?.length ?? 0).toBe(1);
  });

  it("the hint renders AFTER the button, so appearing cannot move the target", () => {
    const btn = FORM.indexOf('disabled={blockedReason !== null || submitting}');
    const hint = FORM.indexOf("<p id={BLOCKED_HINT_ID}");
    expect(btn).toBeGreaterThan(-1);
    expect(hint).toBeGreaterThan(btn);
  });

  it("describedby is absent when nothing blocks, so it never points at nothing", () => {
    expect(FORM).toMatch(/\{blockedReason && \(/);
    expect(FORM).not.toMatch(/aria-describedby="reschedule-submit-blocked"/);
  });

  it("changes no authority: no new action, no DB call, no schema reference", () => {
    expect(FORM).not.toMatch(/from "@\/lib\/supabase/);
    expect(FORM).not.toMatch(/\.rpc\(/);
    expect(FORM).not.toMatch(/acknowledged_policy["']?\s*:/);
    expect(FORM).toMatch(/fd\.set\("starts_at", picked\.start\)/);
  });
});
