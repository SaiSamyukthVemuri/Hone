import { localTimeString12h } from "@/lib/booking/tz";
import { markdownLiteToHtml } from "@/lib/email/markdown-lite";
import { clientPreheader, withPreheader, withTextPreheader } from "@/lib/email/preheader";
import { withReference } from "@/lib/email/subject-reference";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function dayLabel(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(d);
}

function textBlockToHtml(text: string | null | undefined): string {
  return markdownLiteToHtml(text);
}

export function postcareOpening(studioName: string): string {
  return `A message from ${studioName}, with what to do for the next little while. Please read it when you have a moment.`;
}

export type PostcareEmailInputs = {
  clientName: string;
  studioName: string;
  studioEmail: string | null;
  practitionerName: string | null;
  serviceName: string | null;
  startsAt: Date | null;
  timezone: string;
  aftercareText: string | null;
  warningSignsText: string | null;
  productRecommendationsText: string | null;
  reviewUrl: string | null;
  reviewPromptText?: string | null;
  bookingReference: string;
};

export type PostcareEmail = {
  subject: string;
  html: string;
  text: string;
  preview: string;
};

export function postcareSubject(studioName: string, bookingReference: string): string {
  return withReference(`A message from ${studioName}`, bookingReference);
}

export const POSTCARE_PREVIEW_REFERENCE = "(booking reference)";

export function buildPostcareEmail(p: PostcareEmailInputs): PostcareEmail {
  // Security: the column has no database check, so only a web address becomes a link.
  const reviewUrl = p.reviewUrl && /^https?:\/\/\S+$/i.test(p.reviewUrl) ? p.reviewUrl : null;
  const studioLine = p.practitionerName
    ? `${p.practitionerName} at ${p.studioName}`
    : p.studioName;
  const appointmentLine = p.startsAt
    ? `${dayLabel(p.startsAt, p.timezone)} at ${localTimeString12h(
        p.startsAt,
        p.timezone,
      )}`
    : null;

  const aftercareHtml = textBlockToHtml(p.aftercareText);
  const warningHtml = textBlockToHtml(p.warningSignsText);
  const productsHtml = textBlockToHtml(p.productRecommendationsText);

  const subject = postcareSubject(p.studioName, p.bookingReference);

  const htmlSections: string[] = [];
  htmlSections.push(
    `<p>${escapeHtml(postcareOpening(p.studioName))}</p>`,
    `<p>Thanks for coming in${
      appointmentLine ? ` on ${escapeHtml(appointmentLine)}` : ""
    }.</p>`,
  );
  if (p.serviceName) {
    htmlSections.push(
      `<p style="color:#6B6B6B;font-size:14px;">Service: ${escapeHtml(
        p.serviceName,
      )}</p>`,
    );
  }
  if (aftercareHtml) {
    htmlSections.push(
      `<h3 style="margin-top:24px;">Aftercare</h3>`,
      aftercareHtml,
    );
  }
  if (warningHtml) {
    htmlSections.push(
      `<h3 style="margin-top:24px;">What's not normal</h3>`,
      warningHtml,
    );
  }
  if (productsHtml) {
    htmlSections.push(
      `<h3 style="margin-top:24px;">Product recommendations</h3>`,
      productsHtml,
    );
  }
  htmlSections.push(
    `<p style="margin-top:24px;">If something feels unusual or excessive, contact ${escapeHtml(
      studioLine,
    )} directly. This email is post-treatment care information, not a substitute for medical advice or emergency care.</p>`,
  );
  if (p.studioEmail && p.studioEmail.trim().length > 0) {
    htmlSections.push(
      `<p style="margin-top:16px;color:#6B6B6B;font-size:14px;">Contact: <a href="mailto:${escapeHtml(
        p.studioEmail,
      )}">${escapeHtml(p.studioEmail)}</a></p>`,
    );
  }
  if (reviewUrl) {
    const promptCopy =
      p.reviewPromptText && p.reviewPromptText.trim().length > 0
        ? p.reviewPromptText.trim()
        : "If you had a good experience, reviews help small businesses.";
    htmlSections.push(
      `<p style="margin-top:24px;font-size:14px;">${escapeHtml(
        promptCopy,
      )} <a href="${escapeHtml(reviewUrl)}">Leave a review</a>.</p>`,
    );
  }

  htmlSections.push(
    `<p style="margin-top:16px;color:#6B6B6B;font-size:12px;">Booking reference: ${escapeHtml(p.bookingReference.trim())}</p>`,
  );
  const html = `<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#0A0A0A;line-height:1.55;">${htmlSections.join(
    "\n",
  )}</body></html>`;

  const textSections: string[] = [];
  textSections.push(postcareOpening(p.studioName));
  textSections.push(
    `Thanks for coming in${appointmentLine ? ` on ${appointmentLine}` : ""}.`,
  );
  if (p.serviceName) {
    textSections.push(`Service: ${p.serviceName}`);
  }
  if (p.aftercareText && p.aftercareText.trim().length > 0) {
    textSections.push("", "Aftercare", p.aftercareText.trim());
  }
  if (p.warningSignsText && p.warningSignsText.trim().length > 0) {
    textSections.push("", "What's not normal", p.warningSignsText.trim());
  }
  if (
    p.productRecommendationsText &&
    p.productRecommendationsText.trim().length > 0
  ) {
    textSections.push(
      "",
      "Product recommendations",
      p.productRecommendationsText.trim(),
    );
  }
  textSections.push(
    "",
    `If something feels unusual or excessive, contact ${studioLine} directly. This email is post-treatment care information, not a substitute for medical advice or emergency care.`,
  );
  if (p.studioEmail && p.studioEmail.trim().length > 0) {
    textSections.push(`Contact: ${p.studioEmail}`);
  }
  if (reviewUrl) {
    const promptCopy =
      p.reviewPromptText && p.reviewPromptText.trim().length > 0
        ? p.reviewPromptText.trim()
        : "If you had a good experience, reviews help small businesses";
    textSections.push("", `${promptCopy}: ${reviewUrl}`);
  }
  textSections.push("", `Booking reference: ${p.bookingReference.trim()}`);
  const text = textSections.join("\n");

  return {
    subject,
    html: withPreheader(html, clientPreheader(p.studioName)),
    text: withTextPreheader(text, clientPreheader(p.studioName)),
    preview: text,
  };
}
