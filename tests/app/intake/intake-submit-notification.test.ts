import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ACTIONS = readFileSync(
  path.resolve(__dirname, "../../../app/intake/[token]/actions.ts"),
  "utf8",
);
const CODE = ACTIONS.split("\n")
  .filter((l) => !/^\s*\/\//.test(l))
  .join("\n");
function submitBody(): string {
  const start = ACTIONS.indexOf("export async function submitIntakeAction");
  expect(start).toBeGreaterThan(-1);
  const after = ACTIONS.indexOf("\nfunction intakeProfileContributions", start);
  return ACTIONS.slice(start, after > -1 ? after : undefined);
}
describe("intake submit → in-app notification wiring", () => {
  it("imports the PR #164 notification helper", () => {
    expect(CODE).toMatch(
      /import \{ recordPractitionerNotification \} from "@\/lib\/notifications\/practitioner-notifications"/,
    );
  });
  it("calls recordPractitionerNotification with the intake_submitted event", () => {
    const body = submitBody();
    expect(body).toMatch(/recordPractitionerNotification\(\{/);
    expect(body).toMatch(/eventType: "intake_submitted"/);
    expect(body).toMatch(/title: intakeText\.title/);
  });
  it("is studio-scoped with studio-wide visibility (practitionerId null)", () => {
    const body = submitBody();
    expect(body).toMatch(/studioId: existing\.studio_id/);
    expect(body).toMatch(/practitionerId: null/);
    expect(body).toMatch(/clientId: existing\.client_id/);
  });
  it("links to the authenticated intake review page (no token in the href)", () => {
    const body = submitBody();
    expect(body).toContain("href: `/clients/${existing.client_id}/intake?intake=${existing.id}`");
    expect(body).not.toMatch(/href:[^\n]*token/i);
  });
});
describe("intake submit → notification is once-only (idempotent)", () => {
  it("fires only in the winner branch — AFTER the committed CAS-winner guard", () => {
    const body = submitBody();
    const guardIdx = body.indexOf("if (!written.ok) return written");
    const notifyIdx = body.indexOf("recordPractitionerNotification(");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(notifyIdx).toBeGreaterThan(-1);
    expect(notifyIdx).toBeGreaterThan(guardIdx);
  });
  it("fires only after the successful persist (after the atomic submitted command)", () => {
    const body = submitBody();
    const updateIdx = body.indexOf('operation: "submit"');
    const notifyIdx = body.indexOf("recordPractitionerNotification(");
    expect(updateIdx).toBeGreaterThan(-1);
    expect(notifyIdx).toBeGreaterThan(updateIdx);
  });
});
describe("intake submit → notification is privacy-safe", () => {
  it("body is safe text with a client-name fallback — no raw intake answers", () => {
    const body = submitBody();
    expect(body).toMatch(/buildIntakeSubmittedText\(\{ clientName: clientName \|\| null \}\)/);
    expect(body).toMatch(/body: intakeText\.body/);
    const payload = body.slice(body.indexOf("recordPractitionerNotification("));
    expect(payload).not.toMatch(/\bresponses\b/);
    expect(payload).not.toMatch(/\bmerged\b/);
    expect(payload).not.toMatch(/\btoken\b/);
  });
  it("only the client name is looked up for the body (no health columns)", () => {
    const body = submitBody();
    expect(body).toContain("readClientNameFields(admin, existing.studio_id, existing.client_id)");
    const helper = readFileSync("lib/notifications/client-name.ts", "utf8");
    expect(helper).toMatch(/\.select\(`\$\{preferredNameColumn\(includePreferred\)\}name`\)/);
    expect(helper).toMatch(/\.eq\("studio_id", studioId\)/);
  });
});
