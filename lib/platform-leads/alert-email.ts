import { escapeHtml } from "@/lib/email/markdown-lite";
import { leadDetailPath, type PlatformLeadKind } from "./alert-status";

export type PlatformLeadAlertContent = {
  kind: PlatformLeadKind;
  eventAt: string;
};

export type RenderedPlatformLeadAlert = {
  subject: string;
  text: string;
  html: string;
};

export function formatEventTime(eventAt: string): string {
  const at = new Date(eventAt);
  if (Number.isNaN(at.getTime())) return "Time not recorded";
  const iso = at.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function leadConsoleUrl(
  appOrigin: string,
  kind: PlatformLeadKind,
  leadId: string,
): string {
  return `${appOrigin.replace(/\/+$/, "")}${leadDetailPath(kind, leadId)}`;
}

export function renderPlatformLeadAlert(
  c: PlatformLeadAlertContent,
  consoleUrl: string,
): RenderedPlatformLeadAlert {
  const event = c.kind === "demo_request" ? "demo request" : "early-access signup";
  const subject = `New Hone ${event}`;
  const intro = `A new Hone ${event} was saved.`;
  const received = `Received: ${formatEventTime(c.eventAt)}`;
  const link = "Sign in to the admin console to see it (sign-in required):";
  const footer = "This alert went only to the Hone team. Nothing was sent to the prospect, and it holds no details about them.";

  const text = [intro, received, "", link, consoleUrl, "", footer, ""].join("\n");
  const html = [
    `<p>${escapeHtml(intro)}</p>`,
    `<p>${escapeHtml(received)}</p>`,
    `<p><a href="${escapeHtml(consoleUrl)}">Open the admin lead list</a> (sign-in required).</p>`,
    `<p style="color:#666;">${escapeHtml(footer)}</p>`,
  ].join("\n");
  return { subject, text, html };
}
