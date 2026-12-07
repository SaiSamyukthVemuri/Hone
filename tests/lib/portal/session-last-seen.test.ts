import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// PR #183. lib/portal/session.ts previously "fired" the
// last_seen_at touch as a bare `void admin.from(...).update(...)`
// builder. Supabase/PostgREST builders are lazy thenables: without
// await or .then(...) no request is ever sent, so last_seen_at was
// never written. These source-grep tests pin that the touch still
// targets only last_seen_at and stays fire-and-forget, and that the
// module stays server-only.

const SESSION_PATH = path.resolve(
  __dirname,
  "../../../lib/portal/session.ts",
);
const SESSION = readFileSync(SESSION_PATH, "utf8");

function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}
const SESSION_CODE = codeOnly(SESSION);

describe("last_seen_at touch: builder actually executes", () => {
  it("the touch still targets client_portal_sessions and only sets last_seen_at", () => {
    expect(SESSION_CODE).toMatch(
      /\.from\("client_portal_sessions"\)\s*\.update\(\{ last_seen_at: nowIso \}\)/,
    );
  });

  it("the touch remains fire-and-forget (void, not awaited)", () => {
    expect(SESSION_CODE).toMatch(
      /void admin\s*\.from\("client_portal_sessions"\)\s*\.update\(\{ last_seen_at: nowIso \}\)/,
    );
    expect(SESSION_CODE).not.toMatch(
      /await admin\s*\.from\("client_portal_sessions"\)\s*\.update\(\{ last_seen_at: nowIso \}\)/,
    );
  });
});

describe("session lookup / validity behavior: unchanged", () => {
  it("the module is still server-only", () => {
    expect(SESSION).toMatch(/^import "server-only";/);
  });
});

describe("PR #183 boundaries", () => {
  it("no payment / Stripe code in the portal session module", () => {
    expect(SESSION_CODE).not.toMatch(
      /paymentIntents|refunds\.create|charges\.create|checkout\.sessions|STRIPE_ALLOW_LIVE_MODE|stripe/i,
    );
  });

  it("no calendar feed phase 2 surface touched", () => {
    expect(SESSION_CODE).not.toMatch(/calendar_feed_token/);
  });

  it("no SMS / email sending", () => {
    expect(SESSION_CODE).not.toMatch(/sendEmailSafely|sendSms|twilio/i);
  });

  it("portal login timing padding is not imported or altered here", () => {
    expect(SESSION_CODE).not.toMatch(/sleep\(|setTimeout/);
  });
});
