import { openStudioPath } from "@/lib/auth/return-to";
import { HONE_CONTACT } from "@/lib/commercial/statement";
import { escapeHtml } from "@/lib/email/escape-html";
import { EMAIL, emailButton, emailFooterText, emailPage, emailRow, emailTable } from "./frame";

export type AccessNoticeKind = "access_suspended" | "access_reopened";
export type AccessBilling = { state: "none" | "paused" | "runs" | "unknown"; endsAt: string | null; owes: boolean };
export type StudioAccessParams = { kind: AccessNoticeKind; studioId: string; studioName: string; billing: AccessBilling; origin: string };

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: "America/Toronto", dateStyle: "long" });

// Constraint: Stripe still collects an invoice from before a pause, so a pause never reads as nothing to pay.
function billingText({ state, endsAt, owes }: AccessBilling, suspended: boolean): string | null {
  if (state === "none" || (!suspended && state !== "paused")) return null;
  const ends = endsAt ? `It ends on ${day(endsAt)}.` : null;
  return [
    ...(state === "paused" ? [`Your subscription is ${suspended ? "" : "still "}paused. We make no new charges until we resume it.`, ends]
      : state === "runs" ? [ends ? `Your subscription is not paused. ${ends}` : "Your subscription is not paused, so it renews as usual."] : []),
    owes ? "You have an unpaid invoice. It is still owed, and we can still collect it." : null,
    suspended && state !== "paused" ? "Write to us if you have a question about your subscription." : null,
  ].filter(Boolean).join(" ");
}

export function buildStudioAccessEmail(params: StudioAccessParams): { subject: string; html: string; text: string } {
  const origin = params.origin.replace(/\/+$/, "");
  const suspended = params.kind === "access_suspended";
  const subject = suspended ? "Your Hone access is suspended" : "Your Hone access is back";
  const title = subject + ".";
  const lede = suspended
    ? `We suspended access to ${params.studioName}. For now, you and your team cannot sign in to this studio.`
    : `${params.studioName} is open again. You and the team members who had access can sign in.`;
  const billing = billingText(params.billing, suspended);
  const facts = [
    ...(suspended ? [
      { label: "What stays", value: "Your client records, charts, booked visits and settings. We delete nothing." },
      { label: "What stops", value: "New online bookings and appointment reminders." },
      { label: "Your clients", value: "We do not write to your clients about this. Booked visits stay booked, so tell your clients yourself if a visit cannot take place." },
      { label: "What you can do", value: `Write to ${HONE_CONTACT} to ask why, to get your access back, or to ask for a copy of your records. Other studios you work in are not affected.` },
    ] : [
      { label: "What is back", value: "Your records, your schedule, and online booking and reminders as you had set them." },
      { label: "Please check", value: "Look at your next days. Clients could not book online while the studio was closed." },
    ]),
    ...(billing ? [{ label: "Subscription", value: billing }] : []),
  ];
  const [link, button] = suspended ? ["mailto:" + HONE_CONTACT, "Write to Hone"] : [origin + openStudioPath(params.studioId.toLowerCase()), "Open Hone"];
  const html = emailPage({ subject, title, origin, rows: [emailRow(escapeHtml(lede), EMAIL.body), emailTable(facts), emailButton(link, button)] });
  const text = [title, "", lede, "", ...facts.map(({ label, value }) => `${label}: ${value}`), "", `${button}: ${link.replace("mailto:", "")}`, "", ...emailFooterText(origin)].join("\n");
  return { subject, html, text };
}
