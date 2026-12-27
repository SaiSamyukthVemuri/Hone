import type { Statement } from "@/lib/commercial/statement";
import { INVITATION_DAYS } from "@/lib/commercial/offer";
import { escapeHtml } from "@/lib/email/escape-html";
import { EMAIL, emailButton, emailFooterText, emailPage, emailRow, emailTable } from "./frame";
import { studioWelcomeLink } from "./studio-welcome";

export type StudioInvitationParams = { studioId: string; studioName: string; ownerFirstName: string; statement: Statement; origin: string };
export type StudioInvitationEmail = { subject: string; html: string; text: string; link: string };

export function buildStudioInvitationEmail(params: StudioInvitationParams): StudioInvitationEmail {
  const origin = params.origin.replace(/\/+$/, "");
  const link = studioWelcomeLink(origin, true, params.studioId);
  const { headline, rows, sentences } = params.statement;
  const subject = "Welcome to Hone \u2014 your studio is ready";
  const greeting = `Hi ${params.ownerFirstName},`;
  const lede = `${params.studioName} is set up on Hone. Activate it to add your services, hours and clients.`;
  const how = `Sign in with this email address, check the agreement and accept it. The invitation is for you only and works for ${INVITATION_DAYS} days.`;
  const button = "Activate my studio";

  const html = emailPage({
    subject, title: "Your studio is ready.", origin,
    rows: [
      emailRow(escapeHtml(greeting), EMAIL.body, 8),
      emailRow(escapeHtml(lede), EMAIL.body),
      emailRow(`<strong>${escapeHtml(headline)}</strong>`, EMAIL.body, 24),
      emailButton(link, button),
      emailRow(escapeHtml(how), EMAIL.muted, 32),
      emailRow("Your agreement", EMAIL.heading, 8),
      emailTable(rows),
      ...sentences.map((sentence) => emailRow(escapeHtml(sentence), EMAIL.muted, 12)),
    ],
  });

  const text = [
    "Your studio is ready.", "", greeting, "", lede, "", headline, "", `${button}: ${link}`, "", how, "", "Your agreement",
    ...rows.map(({ label, value }) => `${label}: ${value}`), "", ...sentences.flatMap((sentence) => [sentence, ""]),
    ...emailFooterText(origin),
  ].join("\n");
  return { subject, html, text, link };
}
