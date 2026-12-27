import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildInvitationEmail } from "@/lib/email/templates/invitation";
import { buildStudioWelcomeEmail } from "@/lib/email/templates/studio-welcome";

// F26-08 / UX-TEAM-01: the team invitation and the new-owner welcome email hard-coded the production sign-in page,
// so an email sent from any other deployment sent the reader to production. Both now take the sign-in link from the
// caller, which builds it from the canonical app origin.
const SIGN_IN = "https://app.synthetic.invalid/login";
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("sign-in links in team emails", () => {
  it("the invitation email links to the given sign-in page", () => {
    const e = buildInvitationEmail({
      inviteeEmail: "staff@synthetic.invalid",
      inviteeDisplayName: null,
      studioName: "Synthetic Studio",
      inviterName: "Synthetic Owner",
      signInUrl: SIGN_IN,
    });
    expect(e.html).toContain(`href="${SIGN_IN}"`);
    expect(e.text).toContain(`Sign in: ${SIGN_IN}`);
    expect(`${e.html}${e.text}`).not.toContain("hone.care/login");
  });

  it("the invitation email says the teammate accepts the invitation, not that they are added automatically", () => {
    const e = buildInvitationEmail({
      inviteeEmail: "staff@synthetic.invalid",
      inviteeDisplayName: null,
      studioName: "Synthetic Studio",
      inviterName: "Synthetic Owner",
      signInUrl: SIGN_IN,
    });
    for (const body of [e.html, e.text]) {
      expect(body).not.toMatch(/automatically/);
      expect(body).not.toMatch(/sign in at hone\.care/);
      expect(body).toMatch(/accept the invitation/);
    }
  });

  it.each([
    [true, "/accept-invitation", "Accept your invitation"],
    [false, "/open-studio", "Finish setting up"],
  ])("the welcome email links to the given app origin (invited: %s)", (invited, path, label) => {
    const link = `https://app.synthetic.invalid${path}?studio=11111111-1111-4111-8111-111111111111`;
    const e = buildStudioWelcomeEmail({
      studioId: "11111111-1111-4111-8111-111111111111",
      studioName: "Synthetic Studio",
      ownerName: null,
      plan: null,
      invited,
      paid: false,
      origin: "https://app.synthetic.invalid",
    });
    expect(e.html).toContain(`href="${link}"`);
    expect(e.text).toContain(`${label}: ${link}`);
    expect(`${e.html}${e.text}`).not.toMatch(/https:\/\/hone\.care/);
  });

  it("no template keeps a hard-coded sign-in address", () => {
    for (const p of ["lib/email/templates/invitation.ts", "lib/email/templates/studio-welcome.ts", "lib/email/templates/studio-invitation.ts"]) {
      expect(read(p)).not.toMatch(/https:\/\/hone\.care\/login/);
    }
  });

  it("every sender builds the link from the canonical app origin", () => {
    expect(read("app/(app)/settings/team/actions.ts")).toMatch(/signInUrl: `\$\{getRequiredAppOrigin\(\)\}\/login`/);
    expect(read("app/admin/studios/[id]/actions.ts").match(/deliverOwnerWelcome\(admin, \{[^}]*?origin: getRequiredAppOrigin\(\),\s*\}\)/g)).toHaveLength(2);
    expect(read("lib/commercial/server.ts")).toMatch(/studioInvitationPayload\(\{[^}]*origin: getRequiredAppOrigin\(\) \}\)/);
  });
});
