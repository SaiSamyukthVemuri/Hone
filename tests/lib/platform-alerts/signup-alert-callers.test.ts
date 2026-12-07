import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// HON-84: an invitation linked by ANY sign-in path must start the owner's signup-alert drain, or a newly active owner's studio is
// announced only by the daily recovery sweep. Every app file that calls one of the two invitation-linking commands must also call
// scheduleOwnerSignupAlerts. A new sign-in path (for example the self-serve email-code sign-in on #1878) fails here until it does.

const LINKING = /\.rpc\(\s*["'](reconcile_my_pending_invitation|admin_accept_pending_invitation)["']/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("every invitation-linking sign-in path schedules the signup alert", () => {
  const callers = [...walk("app"), ...walk("lib")].filter((f) => LINKING.test(readFileSync(f, "utf8")));

  it("finds the linking callers (guards the guard)", () => {
    expect(callers.map((f) => f.split(path.sep).join("/")).sort()).toEqual(
      // #1878: the auth callback and the email-code sign-in (app/signup/actions.ts) link through the shared resolver.
      expect.arrayContaining(["app/(auth)/accept-invitation/actions.ts", "lib/supabase/invitation-destination.ts"]),
    );
  });

  it("the sign-in paths that link through the shared resolver pass it the signed-in account", () => {
    expect(readFileSync("app/signup/actions.ts", "utf8")).toMatch(/await invitationDestination\(\w+, next, data\.user\.id\)/);
    // #1989 moved the link callback's routing into lib/auth/post-sign-in.ts, shared with the /login sign-in code; it links through
    // the same resolver, so both of those paths start the alert too.
    expect(readFileSync("lib/auth/post-sign-in.ts", "utf8")).toMatch(/await invitationDestination\(supabase, next, userId\)/);
    for (const f of ["app/(auth)/auth/callback/route.ts", "app/(auth)/login/actions.ts"]) {
      expect(readFileSync(f, "utf8"), f).toMatch(/await resolvePostSignInDestination\(\s*supabase,\s*data\.user\.id,/);
    }
  });

  it("each one calls scheduleOwnerSignupAlerts", () => {
    const missing = callers.filter((f) => !/\bscheduleOwnerSignupAlerts\(/.test(readFileSync(f, "utf8")));
    expect(missing, "add scheduleOwnerSignupAlerts(user.id) after a linked or already_linked answer").toEqual([]);
  });
});
