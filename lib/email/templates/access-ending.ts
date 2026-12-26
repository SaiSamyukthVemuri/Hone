import { openStudioPath } from "@/lib/auth/return-to";
import { HONE_CONTACT, longDate, teamLabel } from "@/lib/commercial/statement";
import { escapeHtml } from "@/lib/email/escape-html";
import { PLANS, planPriceLabel, type PlanKey } from "@/lib/subscriptions/plans";
import { EMAIL, emailButton, emailFooterText, emailPage, emailRow, emailTable } from "./frame";

export type AccessEndingParams = { studioId: string; studioName: string; lastDay: string; origin: string };

const option = (plan: PlanKey) => ({
  label: PLANS[plan].label,
  value: `${planPriceLabel(plan).replace("/month", " per month")}, before tax. ${teamLabel({ practitioners: PLANS[plan].practitionerLimit, receptionists: PLANS[plan].receptionistLimit })}.`,
});

export function buildAccessEndingEmail(params: AccessEndingParams): { subject: string; html: string; text: string; link: string } {
  const origin = params.origin.replace(/\/+$/, "");
  const link = origin + openStudioPath(params.studioId.toLowerCase(), "/settings/subscription");
  const day = longDate(params.lastDay);
  const subject = "Your complimentary access to Hone is ending";
  const title = "Your complimentary access is ending.";
  const lede = `${params.studioName} uses Hone without a subscription. This is our written notice that this arrangement ends. Nothing changes before the last day.`;
  const facts = [
    { label: "Last day", value: day },
    { label: "After that day", value: "New bookings and new charts stop." },
    { label: "What stays", value: "You can still view and edit your records, use the data export in Settings, and chart visits that were booked before then." },
    { label: "Payment", value: "We do not charge you, and your studio does not move to a paid plan by itself." },
  ];
  const choose = "To keep booking and charting, choose a plan in Settings, Subscription. You see the full price and any tax before you agree. A plan starts and is charged on the day you choose it, then renews each month until you cancel.";
  const plans = [option("solo"), option("studio")];
  const button = "See the plans";
  const other = `If you have another written agreement with Hone, or need a larger team, write to ${HONE_CONTACT}.`;

  const html = emailPage({
    subject, title, origin,
    rows: [
      emailRow(escapeHtml(lede), EMAIL.body),
      emailTable(facts),
      emailRow(escapeHtml(choose), EMAIL.body, 24),
      emailTable(plans),
      emailButton(link, button),
      emailRow(escapeHtml(other), EMAIL.muted, 12),
    ],
  });
  const lines = (rows: typeof facts) => rows.map(({ label, value }) => `${label}: ${value}`);
  const text = [title, "", lede, "", ...lines(facts), "", choose, "", ...lines(plans), "", `${button}: ${link}`, "", other, "", ...emailFooterText(origin)].join("\n");
  return { subject, html, text, link };
}
