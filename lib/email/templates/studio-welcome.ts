import { planPriceLabel, PLANS, teamAllowance, type PlanKey } from "@/lib/subscriptions/plans";

export const STUDIO_WELCOME_SUPPORT_EMAIL = "hello@hone.care";

export type StudioWelcomeParams = {
  studioId: string;
  studioName: string;
  ownerName: string | null;
  plan: PlanKey | null;
  invited: boolean;
  origin: string;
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

export function studioWelcomeLink(origin: string, invited: boolean, studioId: string): string {
  const studio = "?studio=" + encodeURIComponent(studioId);
  return origin.replace(/\/+$/, "") + (invited ? "/accept-invitation" : "/open-studio") + studio;
}

export function buildStudioWelcomeEmail(params: StudioWelcomeParams): StudioWelcomeEmail {
  const studio = params.studioName.trim() || "your studio";
  const name = params.ownerName?.trim();
  const link = studioWelcomeLink(params.origin, params.invited, params.studioId);
  const plan = params.plan ? PLANS[params.plan] : null;

  const subject = params.studioName.trim() ? `Welcome to Hone, ${studio}` : "Welcome to Hone";
  const headline = "Welcome to Hone.";
  const greeting = name ? `${name}, ` : "";
  const lede = params.invited
    ? `${greeting}Hone has set up ${studio} for you. Accept your invitation to join it as the owner: sign in with this email address, then confirm Hone's current Terms of Service and Privacy Policy.`
    : `${greeting}${params.studioName.trim() || "Your studio"} is ready on Hone. Sign in to finish setting it up: your studio details, services, hours and booking page.`;
  const planLine = plan
    ? `Plan: ${plan.label}${params.paid ? `, ${planPriceLabel(plan.key)}` : ""} (${teamAllowance(plan.key)}).`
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
              <td style="padding-bottom:24px; ${muted}">${params.studioName.trim() ? `Studio: ${escapeHtml(studio)}<br />` : ""}${escapeHtml(planLine || "")}</td>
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
    ...(params.studioName.trim() ? [`Studio: ${studio}`] : []),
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
