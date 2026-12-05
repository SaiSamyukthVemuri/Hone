import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// HON-44 follow-up (Sam, 5 Dec): a practitioner who opens a visit they can see,
// for a client with NO intake on file, can request the intake right there. The
// visit reuses the existing request flow, the "Send a new intake form" card and
// its server action (requestIntakeUpdateAction, which re-authorizes the client
// from the session). No new action, no new write path. The browser proof is
// e2e/visit-request-intake.spec.ts.

const PAGE = readFileSync(join(process.cwd(), "app/(app)/calendar/[id]/page.tsx"), "utf8");

function functionSource(name: string): string {
  const start = PAGE.indexOf(`function ${name}(`);
  if (start === -1) return "";
  const after = PAGE.slice(start);
  const end = after.search(/\n(?:\/\/ -{10,}|(?:export )?(?:async )?function )/);
  return end === -1 ? after : after.slice(0, end);
}

describe("visit-level Request intake", () => {
  it("imports the existing Send a new intake form card, not a copy", () => {
    expect(PAGE).toMatch(
      /import \{ IntakeReissueCard \} from "@\/app\/\(app\)\/clients\/\[id\]\/intake\/IntakeReissueCard";/,
    );
  });

  it("the client briefing offers it only when no intake is on file, for that visit's own client", () => {
    const card = functionSource("ClientBriefingCard");
    expect(card).toMatch(
      /\{!intake && \(\s*<div className="mt-3">\s*<IntakeReissueCard clientId=\{client\.id\} clientHasEmail=\{!!client\.email\} \/>\s*<\/div>\s*\)\}/,
    );
    // Exactly one use on the page: never offered beside a started, submitted or reviewed intake.
    expect(PAGE.match(/<IntakeReissueCard\b/g) ?? []).toHaveLength(1);
  });

  it("adds no new server action or write to the visit page", () => {
    expect(PAGE).not.toMatch(/requestIntakeUpdateAction|createIntakeRequestForClient/);
  });
});
