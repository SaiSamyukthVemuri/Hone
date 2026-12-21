import { escapeHtml } from "@/lib/email/escape-html";
import { buildPortalMagicLinkEmail } from "@/lib/email/templates/portal-magic-link";
import {
  buildWaitlistRecipientProofEmail,
  minutesPhrase,
  type WaitlistRecipientProofEmailInput,
} from "@/lib/email/templates/waitlist-recipient-proof";
import { lockedButton, lockedParagraph, renderLockedFrame, safeHref } from "./render";
import type { Theme } from "./designs";
import type { EmailData, RenderedEmail, StudioFacts } from "./types";

// Constraint: wording, links and expiry are Hone's; subject and text are the builder's, byte for byte.
export const LOCKED_TEMPLATE_KEYS = ["waitlist_recipient_proof", "portal_sign_in"] as const;
export type LockedTemplateKey = (typeof LOCKED_TEMPLATE_KEYS)[number];

export type LockedInputs = {
  waitlist_recipient_proof: WaitlistRecipientProofEmailInput;
  portal_sign_in: { studioName: string; magicLink: string };
};

export const LOCKED_TEMPLATES: Readonly<Record<LockedTemplateKey, { label: string; description: string }>> = {
  waitlist_recipient_proof: {
    label: "Waitlist confirmation code",
    description: "The one-time code a client enters before booking or turning down a waitlist opening. Its wording is set by Hone.",
  },
  portal_sign_in: {
    label: "Client portal sign-in link",
    description: "The secure link a client uses to sign in to your client portal. Its wording, link and expiry are set by Hone.",
  },
};

const TEST_TEXT = "TEST EMAIL. Sample data only. Not sent to a client.\n\n";

function frameData(studio: StudioFacts, test: boolean): EmailData {
  return {
    client: { firstName: null, fullName: null },
    appointment: null,
    studio,
    policy: null,
    preparation: null,
    intakeOutstanding: false,
    bookingReference: null,
    change: null,
    actions: {},
    test,
  };
}

function heading(theme: Theme, text: string): string {
  return `<h1 style="margin:0 0 16px 0; font-family:${theme.headingFont}; font-size:28px; font-weight:400; line-height:1.15; color:${theme.ink};">${escapeHtml(text)}</h1>`;
}

function note(theme: Theme, text: string): string {
  return lockedParagraph(theme, escapeHtml(text), ` font-size:13px; color:${theme.muted};`);
}

function proofBody(theme: Theme, input: WaitlistRecipientProofEmailInput): string {
  const studio = input.studioName.trim() || "your studio";
  const consequence = input.action === "decline" ? `turn down the opening at ${studio}` : `book your consultation with ${studio}`;
  const code = `<p style="margin:0 0 20px 0;"><span style="display:inline-block; padding:18px 28px; background:${theme.tint}; border-radius:6px; font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:30px; font-weight:600; letter-spacing:0.28em; line-height:1; color:${theme.ink};">${escapeHtml(input.code.trim())}</span></p>`;
  return [
    heading(theme, "Your confirmation code."),
    lockedParagraph(theme, escapeHtml(`Enter this code on the page you already have open to ${consequence}.`)),
    code,
    note(theme, `The code expires in ${minutesPhrase(input.windowMinutes)} and can be used once. If you asked for a new code, any earlier code has already stopped working.`),
    note(theme, "If you did not ask for this, you can ignore this email. Nothing will happen without the code."),
  ].join("");
}

function signInBody(theme: Theme, input: { studioName: string; magicLink: string }): string {
  const studio = input.studioName.trim() || "your studio";
  const href = safeHref(input.magicLink);
  if (!href) throw new Error("locked_link_unsafe");
  return [
    heading(theme, "Your secure sign-in link."),
    lockedParagraph(theme, `Use the button below to sign in to your <strong>${escapeHtml(studio)}</strong> client portal.`),
    lockedButton(theme, href, "Open my portal"),
    note(theme, "Or paste this link into your browser:"),
    lockedParagraph(theme, escapeHtml(href), ` font-size:13px; word-break:break-all; color:${theme.muted};`),
    note(theme, "This link expires in 1 hour. If you did not request this, you can ignore this email."),
  ].join("");
}

export function renderLockedEmail<K extends LockedTemplateKey>(
  key: K,
  input: LockedInputs[K],
  frame: { theme: Theme; studio: StudioFacts; test?: boolean; assetOrigin?: string | null },
): RenderedEmail {
  const test = frame.test === true;
  const data = frameData(frame.studio, test);
  if (key === "waitlist_recipient_proof") {
    const i = input as LockedInputs["waitlist_recipient_proof"];
    const built = buildWaitlistRecipientProofEmail(i);
    const html = renderLockedFrame({ theme: frame.theme, data, subject: built.subject, mainHtml: proofBody(frame.theme, i), assetOrigin: frame.assetOrigin });
    return { subject: test ? `[TEST] ${built.subject}` : built.subject, html, text: test ? `${TEST_TEXT}${built.text}` : built.text };
  }
  const i = input as LockedInputs["portal_sign_in"];
  const built = buildPortalMagicLinkEmail(i);
  const html = renderLockedFrame({ theme: frame.theme, data, subject: built.subject, mainHtml: signInBody(frame.theme, i), assetOrigin: frame.assetOrigin });
  return { subject: test ? `[TEST] ${built.subject}` : built.subject, html, text: test ? `${TEST_TEXT}${built.text}` : built.text };
}
