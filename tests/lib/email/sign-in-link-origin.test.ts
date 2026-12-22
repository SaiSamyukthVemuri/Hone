import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildInvitationEmail } from "@/lib/email/templates/invitation";
import { buildWelcomeEmail } from "@/lib/email/templates/welcome";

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

  it("the welcome email links to the given sign-in page", () => {
    const e = buildWelcomeEmail({
      ownerDisplayName: null,
      ownerEmail: "owner@synthetic.invalid",
      studioName: "Synthetic Studio",
      bookingUrl: "",
      signInUrl: SIGN_IN,
    });
    expect(e.html).toContain(`href="${SIGN_IN}"`);
    expect(e.text).toContain(`Sign in: ${SIGN_IN}`);
    expect(`${e.html}${e.text}`).not.toContain("hone.care/login");
  });

  it("neither template keeps a hard-coded sign-in address", () => {
    for (const p of ["lib/email/templates/invitation.ts", "lib/email/templates/welcome.ts"]) {
      expect(read(p)).not.toMatch(/https:\/\/hone\.care\/login/);
    }
  });

  it("both senders build the link from the canonical app origin", () => {
    for (const p of ["app/(app)/settings/team/actions.ts", "lib/email/send-welcome.ts"]) {
      expect(read(p)).toMatch(/signInUrl: `\$\{getRequiredAppOrigin\(\)\}\/login`/);
    }
  });
});
