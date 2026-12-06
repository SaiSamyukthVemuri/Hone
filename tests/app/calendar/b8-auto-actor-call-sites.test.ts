import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const CALL_SITES = [
  {
    file: "app/(app)/calendar/actions.ts",
    expected: "practitioner.id",
  },
] as const;

describe("HON-45 — starting a chart never triggers postcare", () => {
  it("the session-start action has no auto-send call and no completion command", () => {
    const src = read("app/(app)/clients/[id]/sessions/new/actions.ts");
    expect(src).not.toMatch(/autoSendPostcareOnComplete/);
    expect(src).not.toMatch(/mark_appointment_complete/);
  });
});

describe("B8 — auto-send receives a server-resolved practitioner at every call site", () => {
  it.each(CALL_SITES)(
    "$file forwards $expected",
    ({ file, expected }) => {
      const src = read(file);
      const calls = [...src.matchAll(/autoSendPostcareOnComplete\(([^)]*)\)/g)].map((m) =>
        m[1].replace(/\s+/g, " ").trim(),
      );
      expect(calls.length, `${file} must still call autoSendPostcareOnComplete`).toBe(1);

      const args = calls[0].split(",").map((a) => a.trim());
      expect(args.length, "the actor argument must be present").toBeGreaterThanOrEqual(3);
      expect(args[2], `${file}: third argument must be the resolved practitioner`).toBe(
        expected,
      );
    },
  );

  it("no call site substitutes a synthetic, transport or client-supplied actor", () => {
    const forbidden = [
      /autoSendPostcareOnComplete\([^)]*["']system["']/,
      /autoSendPostcareOnComplete\([^)]*["']service_role["']/,
      /autoSendPostcareOnComplete\([^)]*["'][0-9a-f]{8}-[0-9a-f]{4}-/i,
      /autoSendPostcareOnComplete\([^)]*appt\.practitioner_id/,
      /autoSendPostcareOnComplete\([^)]*appointment\.practitioner_id/,
      /autoSendPostcareOnComplete\([^)]*formData/,
    ];
    for (const { file } of CALL_SITES) {
      const src = read(file);
      for (const pattern of forbidden) {
        expect(pattern.test(src), `${file} must not pass ${pattern}`).toBe(false);
      }
    }
  });

  it("the helper still REQUIRES the actor — it cannot be quietly dropped", () => {
    const helper = read("app/(app)/calendar/postcare-auto-send.ts");
    expect(helper).toMatch(/actorPractitionerId: string,/);
    expect(helper, "the actor must not be optional").not.toMatch(
      /actorPractitionerId\?: string/,
    );
    expect(helper).toMatch(/p_actor_practitioner_id: actorPractitionerId/);
  });
});
