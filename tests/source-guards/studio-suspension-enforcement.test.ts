import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// HON-83. Where suspension is enforced in the APPLICATION, beside the database gates in 0412
// (proved in tests/db/studio-suspension.db.test.ts). Each surface that reads a studio row with
// the service-role client bypasses row security, so it must ask studioIsSuspended itself. The
// list is the contract; a new service-role surface that serves a studio's clients or staff
// belongs here.

const code = (p: string) => readFileSync(p, "utf8").replace(/\/\/.*$/gm, "");

describe("public booking refuses a suspended studio before any read or write", () => {
  it("the /book page renders the online-booking-unavailable state instead of the form", () => {
    const src = code("app/book/[slug]/page.tsx");
    expect(src).toMatch(/import \{[^}]*studioIsSuspended[^}]*\} from "@\/lib\/studios\/suspension"/);
    const i = src.indexOf("studioIsSuspended(studio)");
    expect(i).toBeGreaterThan(-1);
    expect(i).toBeLessThan(src.indexOf("createAdminClient()"));
  });

  it("every getStudioBySlug in the booking and waitlist actions is followed by the suspension refusal", () => {
    for (const p of ["app/book/[slug]/actions.ts", "app/book/[slug]/waitlist-actions.ts"]) {
      const src = code(p);
      const lookups = [...src.matchAll(/await getStudioBySlug\(/g)].length;
      expect(lookups).toBeGreaterThan(0);
      expect([...src.matchAll(/studioIsSuspended\(studio\)/g)].length).toBe(lookups);
    }
  });
});

describe("scheduled work skips a suspended studio before it claims anything", () => {
  it("both reminder passes (email and SMS) skip a suspended studio before the claim, so no attempt is spent", () => {
    const src = code("app/api/cron/appointment-reminders/route.ts");
    for (const fn of ["async function sendReminderPass(", "async function sendSmsReminderPass("]) {
      const body = src.slice(src.indexOf(fn));
      const skip = body.indexOf("studioIsSuspended(appt.studio)");
      expect(skip).toBeGreaterThan(-1);
      // The email pass claims with claimEmailSendOutcome; the SMS pass claims inside sendFn (the send helper).
      const claim = body.search(/await claimEmailSendOutcome\(|await sendFn\(/);
      expect(claim).toBeGreaterThan(-1);
      expect(skip).toBeLessThan(claim);
    }
  });

  it("Google outbound sync treats a suspended studio exactly like its outbound flag being off", () => {
    const src = code("lib/google-calendar/sync/worker-runtime.ts");
    const reader = src.slice(src.indexOf("function makeOutboundReader("), src.indexOf("function makeAdminClaim("));
    expect(reader).toMatch(/studioIsSuspended\(data\)/);
  });
});

describe("staff surfaces that do not pass through row security", () => {
  it("the practitioner calendar feed answers 404 for a suspended studio", () => {
    const src = code("app/calendar-feed/[token]/route.ts");
    const i = src.indexOf("studioIsSuspended(");
    expect(i).toBeGreaterThan(-1);
    expect(i).toBeLessThan(src.indexOf('.from("appointments")'));
  });

  it("the desk guard drops suspended studios from the receptionist's rows", () => {
    expect(code("lib/desk/guard.ts")).toMatch(/loadMySuspendedStudios\(supabase\)/);
    expect(code("lib/admin/studio-suspension.ts")).toMatch(/rpc\("my_suspended_studios"/);
  });

  it("/no-access explains a suspended studio instead of the invite-only copy", () => {
    expect(code("app/(auth)/no-access/page.tsx")).toMatch(/loadMySuspendedStudios\(/);
  });
});

describe("client links follow the self-service policy, which suspension turns off", () => {
  it("the one policy reader returns all-off for a suspended studio", () => {
    const src = code("lib/booking/client-self-service-policy.ts");
    const fn = src.slice(src.indexOf("export function clientSelfServicePolicyFromStudio("));
    expect(fn.indexOf("studioIsSuspended(studio)")).toBeGreaterThan(-1);
    expect(fn.indexOf("studioIsSuspended(studio)")).toBeLessThan(fn.indexOf("cancellation: flag("));
  });
});
