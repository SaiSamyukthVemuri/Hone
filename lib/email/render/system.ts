import { escapeHtml } from "@/lib/email/escape-html";
import { buildInvitationEmail } from "@/lib/email/templates/invitation";
import { resolveTheme, type Theme } from "./designs";
import { lockedButton, lockedParagraph, renderLockedFrame, safeHref } from "./render";
import type { EmailData, RenderedEmail, StudioFacts } from "./types";

// Constraint: Hone-owned emails use one central Hone theme; no studio setting can reach them.
export const SYSTEM_EMAIL_KEYS = ["team_invitation"] as const;
export type SystemEmailKey = (typeof SYSTEM_EMAIL_KEYS)[number];

export type SystemInputs = {
  team_invitation: { inviteeEmail: string; inviteeDisplayName: string | null; studioName: string; inviterName: string };
};

const SIGN_IN_URL = "https://hone.care/login";
const HONE: StudioFacts = { name: "Hone", phone: null, email: "hello@hone.care", website: "https://hone.care", address: null };
export const HONE_THEME: Theme = resolveTheme({ studioName: "Hone", global: { designKey: "hone_default" } });

function frame(test: boolean): EmailData {
  return {
    client: { firstName: null, fullName: null },
    appointment: null,
    studio: HONE,
    policy: null,
    preparation: null,
    intakeOutstanding: false,
    bookingReference: null,
    change: null,
    actions: {},
    test,
  };
}

const h1 = (text: string) =>
  `<h1 style="margin:0 0 16px 0; font-family:${HONE_THEME.headingFont}; font-size:28px; font-weight:400; line-height:1.15; color:${HONE_THEME.ink};">${escapeHtml(text)}</h1>`;
const p = (text: string) => lockedParagraph(HONE_THEME, escapeHtml(text));
const small = (html: string) => lockedParagraph(HONE_THEME, html, ` font-size:14px; color:${HONE_THEME.muted};`);

function invitationBody(i: SystemInputs["team_invitation"]): string {
  const greeting = i.inviteeDisplayName?.trim() || i.inviteeEmail;
  return [
    h1(`You've been invited to ${i.studioName}.`),
    p(`${greeting},`),
    p(`${i.inviterName} invited you to join ${i.studioName} on Hone, the charting tool for electrolysis and laser practitioners.`),
    p(`To join the team, sign in at hone.care using ${i.inviteeEmail}. You'll be added to ${i.studioName} automatically.`),
    lockedButton(HONE_THEME, SIGN_IN_URL, "Sign in"),
  ].join("");
}

export function renderSystemEmail<K extends SystemEmailKey>(key: K, input: SystemInputs[K], opts: { test?: boolean } = {}): RenderedEmail {
  const test = opts.test === true;
  const built = buildInvitationEmail(input);
  const mainHtml = invitationBody(input);
  const html = renderLockedFrame({ theme: HONE_THEME, data: frame(test), subject: built.subject, mainHtml });
  return {
    subject: test ? `[TEST] ${built.subject}` : built.subject,
    html,
    text: test ? `TEST EMAIL. Sample data only. Not sent to a client.\n\n${built.text}` : built.text,
  };
}
