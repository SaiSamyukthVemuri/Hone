export const deliveryKinds = {
  appointment_confirmation: "Booking confirmation",
  appointment_reminder_24h: "24-hour reminder",
  appointment_reminder_2h: "2-hour reminder",
  appointment_cancellation: "Cancellation",
  appointment_reschedule: "Reschedule",
  waitlist_join_acknowledgement: "Waitlist sign-up",
  waitlist_invitation: "Waitlist invitation",
};

export const deliveryStates = {
  claimed: "Attempt started",
  skipped: "Skipped",
  refused: "Not sent",
  unknown: "Outcome unknown",
  accepted: "Accepted",
  queued: "Queued",
  sending: "Sending",
  sent: "Sent",
  delivered: "Reported delivered",
  failed: "Failed",
  undelivered: "Not delivered",
  delivery_delayed: "Delivery delayed",
  bounced: "Bounced",
  suppressed: "Email blocked",
};

const reasons = {
  time: "Outside texting hours.",
  permission: "Text permission wasn’t confirmed. Respect the client’s communication choices.",
  destination: "Check that the client has a supported mobile number.",
  held: "Check the studio’s message settings.",
  carrier: "A US carrier blocked the text. Check the studio’s sender status.",
};

export type DeliveryCursor = { at: string; key: string };
export type DeliveryAttempt = {
  channel: "sms" | "email";
  purpose: keyof typeof deliveryKinds;
  status: keyof typeof deliveryStates;
  reason: keyof typeof reasons | null;
  attempted_at: string;
  tie: string;
};
export type DeliveryPage = { items: DeliveryAttempt[]; next: DeliveryCursor | null };

const SIZE = 20;
const issues = new Set(["refused", "failed", "undelivered", "unknown", "delivery_delayed", "bounced", "suppressed"]);
const onlyText = new Set(["queued", "sending", "undelivered"]);
const onlyEmail = new Set(["delivery_delayed", "bounced", "suppressed"]);

function time(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value.slice(0, 23) + "Z";
}

function tie(value: unknown): value is string {
  return typeof value === "string" && /^[es][0-9a-f]{64}$/.test(value);
}

export function validDeliveryCursor(cursor: unknown): cursor is DeliveryCursor {
  if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) return false;
  const c = cursor as Partial<DeliveryCursor>;
  return Object.keys(c).length === 2 && time(c.at) && tie(c.key);
}

function validAttempt(value: unknown): value is DeliveryAttempt {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const r = value as Partial<DeliveryAttempt>;
  if (Object.keys(r).length !== 6 || (r.channel !== "sms" && r.channel !== "email") ||
      typeof r.purpose !== "string" || !Object.hasOwn(deliveryKinds, r.purpose) ||
      typeof r.status !== "string" || !Object.hasOwn(deliveryStates, r.status) ||
      (r.reason !== null && (typeof r.reason !== "string" || !Object.hasOwn(reasons, r.reason))) ||
      !time(r.attempted_at) || !tie(r.tie) || r.tie[0] !== r.channel[0]) return false;
  if (r.channel === "sms") return !onlyEmail.has(r.status);
  return !onlyText.has(r.status) && (r.reason === null || r.reason === "held");
}

export function deliveryPage(data: unknown, attention: boolean, before: DeliveryCursor | null): DeliveryPage | null {
  if (!Array.isArray(data) || data.length > SIZE + 1) return null;
  let previous = before;
  const items: DeliveryAttempt[] = [];
  for (const row of data) {
    if (!validAttempt(row) || (attention && !issues.has(row.status))) return null;
    if (previous && (row.attempted_at > previous.at || (row.attempted_at === previous.at && row.tie >= previous.key))) return null;
    previous = { at: row.attempted_at, key: row.tie };
    if (items.length < SIZE) items.push(row);
  }
  const last = items.at(-1);
  return { items, next: last && data.length > SIZE ? { at: last.attempted_at, key: last.tie } : null };
}

export function deliveryGuidance(row: DeliveryAttempt): string | null {
  if (row.status === "delivered") return null;
  const mail = row.channel === "sms" ? " Email status can’t be matched to this text." : "";
  if (row.status === "skipped") {
    return (row.reason ? reasons[row.reason] : reasons.held) + mail;
  }
  if (row.status === "unknown" || row.status === "delivery_delayed" || row.status === "claimed") {
    return "The message may still arrive. Don’t send another copy. Refresh to check for updates." + mail;
  }
  if (!issues.has(row.status)) return null;
  if (row.channel === "email") {
    return "Check the email address and contact preferences. Don’t resend this email.";
  }
  const detail = row.reason ? reasons[row.reason] + " " : "";
  const review = row.purpose.startsWith("waitlist_")
    ? "Check the current waitlist entry and contact preferences."
    : "Check the current appointment and contact preferences.";
  return detail + review + mail + " Don’t resend this message.";
}
