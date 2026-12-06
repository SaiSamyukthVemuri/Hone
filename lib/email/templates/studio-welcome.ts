// "Welcome to Hone": the ONE branded email a new studio's owner receives once the studio exists (Sam, 6 Dec, #1878).
// Two variants of the same message:
//   * paid    the owner bought the studio themselves and is already its owner: the link opens THAT studio to finish setup;
//   * invited Hone's operator made the studio and invited the owner, who has NOT joined yet: the link is the owner
//             invitation's acceptance page, where they sign in with this address and confirm Hone's current policies,
//             and which then opens that studio.
// Pure and deterministic: the same input renders the same bytes, so a retry under the same provider key sends the same
// message. Matches the transactional style of welcome.ts and invitation.ts (warm off-white, Georgia headline, black CTA).

import { PLANS, teamAllowance, type PlanKey } from "@/lib/subscriptions/plans";

export const STUDIO_WELCOME_SUPPORT_EMAIL = "hello@hone.care";

export type StudioWelcomeParams = {
  /** The studio this email welcomes: its link opens THIS studio, whichever one the owner's browser has selected. */
  studioId: string;
  studioName: string;
  ownerName: string | null;
  /** The plan the studio was created on. Null when it is not known (an operator's resend of an older studio). */
  plan: PlanKey | null;
  /** true: an operator-made studio the owner still has to accept. false: a paid studio the owner already owns. */
  invited: boolean;
  /** The deployment's own origin (getRequiredAppOrigin), never a hard-coded host. */
  origin: string;
  /** Paid studios only: the monthly price is shown. An operator-made studio's terms were agreed outside self-serve billing. */
  paid: boolean;
};

export type StudioWelcomeEmail = { subject: string; html: string; text: string; link: string };

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Both links name the studio (Codex P2 4818914158). An owner who has joined opens it through /open-studio, which selects it
// only for its active owner; an invited owner accepts first, and the acceptance carries the studio to the same route.
export function studioWelcomeLink(origin: string, invited: boolean, studioId: string): string {
  const studio = "?studio=" + encodeURIComponent(studioId);
  return origin.replace(/\/+$/, "") + (invited ? "/accept-invitation" : "/open-studio") + studio;
}

export function buildStudioWelcomeEmail(params: StudioWelcomeParams): StudioWelcomeEmail {
  const studio = params.studioName.trim() || "your studio";
  const name = params.ownerName?.trim();
  const link = studioWelcomeLink(params.origin, params.invited, params.studioId);
  const plan = params.plan ? PLANS[params.plan] : null;

  const subject = `Welcome to Hone, ${studio}`;
  const headline = "Welcome to Hone.";
  const greeting = name ? `${name}, ` : "";
  const lede = params.invited
    ? `${greeting}Hone has set up ${studio} for you. Accept your invitation to join it as the owner: sign in with this email address, then confirm Hone's current Terms of Service and Privacy Policy.`
    : `${greeting}${studio} is ready on Hone. Sign in to finish setting it up: your studio details, services, hours and booking page.`;
  const planLine = plan
    ? `Plan: ${plan.label}${params.paid ? `, US$${plan.unitAmount / 100} a month` : ""} (${teamAllowance(plan.key)}).`
    : null;
  const cta = params.invited ? "Accept your invitation" : "Finish setting up";
  const support = `Questions? Email ${STUDIO_WELCOME_SUPPORT_EMAIL}.`;

  const cell = "font-family:-apple-system, system-ui, sans-serif; font-size:16px; line-height:1.6; color:#0A0A0A;";
  const muted = "font-family:-apple-system, system-ui, sans-serif; font-size:14px; line-height:1.6; color:#6B6B6B;";
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0; padding:0; background-color:#FAFAF7; color:#0A0A0A;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#FAFAF7; padding:40px 20px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
            <tr>
              <td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em; color:#0A0A0A;">Hone</td>
            </tr>
            <tr>
              <td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:28px; letter-spacing:-0.02em; line-height:1.15; color:#0A0A0A;">${escapeHtml(headline)}</td>
            </tr>
            <tr>
              <td style="padding-bottom:16px; ${cell}">${escapeHtml(lede)}</td>
            </tr>
            <tr>
              <td style="padding-bottom:24px; ${muted}">Studio: ${escapeHtml(studio)}${planLine ? `<br />${escapeHtml(planLine)}` : ""}</td>
            </tr>
            <tr>
              <td style="padding-bottom:32px;">
                <a href="${escapeHtml(link)}" style="display:inline-block; padding:14px 28px; background-color:#0A0A0A; color:#FAFAF7; font-family:-apple-system, system-ui, sans-serif; font-size:13px; font-weight:600; letter-spacing:0.05em; text-decoration:none;">${escapeHtml(cta)}</a>
              </td>
            </tr>
            <tr>
              <td style="padding-bottom:24px; border-top:1px solid #E5E2DA;"></td>
            </tr>
            <tr>
              <td style="font-family:-apple-system, system-ui, sans-serif; font-size:12px; line-height:1.6; color:#6B6B6B;">
                Questions? Email <a href="mailto:${STUDIO_WELCOME_SUPPORT_EMAIL}" style="color:#6B6B6B;">${STUDIO_WELCOME_SUPPORT_EMAIL}</a>.
              </td>
            </tr>
            <tr>
              <td style="padding-top:8px; font-family:-apple-system, system-ui, sans-serif; font-size:11px; line-height:1.6; letter-spacing:0.15em; text-transform:uppercase; color:#6B6B6B;">Hone &middot; Charting software for electrolysis and laser practitioners</td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const text = [
    headline,
    "",
    lede,
    "",
    `Studio: ${studio}`,
    ...(planLine ? [planLine] : []),
    "",
    `${cta}: ${link}`,
    "",
    support,
    "",
    "Hone. Charting software for electrolysis and laser practitioners.",
  ].join("\n");

  return { subject, html, text, link };
}
