import { addDays } from "@/lib/booking/tz";
import type { Attention, AttentionTone } from "./attention";
import { countText, moneyText } from "./business/format";
import { dayOf, REPORT_TIME_ZONE } from "./business/period";
import type { Sample } from "./business/sample";
import { standingAt, type SubscriptionChange } from "./business/definitions";

export type AlertRow = { id: string; at: string; event: string; severity: "info" | "warning" | "critical"; studioId: string | null; record: string; attempt: string | null };
export type IssueRow = { key: string; name: string; cell: string; href: string };
export type Bars = { unit: "hour" | "day"; values: { label: string; value: number }[] };
export type Issue = {
  key: string; tone: AttentionTone; title: string; short: string; brief: string; summary: string; facts: string[];
  first: string | null; latest: string | null; impact: { title: string; text: string }; columns: [string, string]; rows: IssueRow[]; bars: Bars | null;
  action: { label: string; href: string } | null; alerts: AlertRow[]; noun: [string, string]; attempts: string; email: boolean;
  figure: { value: string; note: string } | null;
};
export type Names = ReadonlyMap<string, string>;

type Cause = { key: string; match: RegExp; title: string; noun: [string, string]; attempts?: string; impact: [string, string]; link?: [string, string]; email?: true };
const RECORD: [string, string] = ["record", "records"];
const CAUSES: readonly Cause[] = [
  { key: "tests", match: /^(smoke_)?test_/, title: "Test alerts", noun: ["test", "tests"], impact: ["Nothing is wrong.", "Somebody at Hone pressed the test button on this page. Resolve them when you have seen the email."] },
  { key: "receipts", match: /receipt_/, title: "Receipt emails failed", noun: ["receipt", "receipts"], attempts: "failed attempt", email: true, impact: ["The payments succeeded.", "Check delivery before retrying a receipt. Never charge again."] },
  { key: "refunds", match: /refund/, title: "Refunds need a check", noun: ["refund", "refunds"], impact: ["A client may wait for money.", "Compare the refund with Stripe before anybody refunds again."], link: ["Open payment review", "/admin/payments/manual-review"] },
  { key: "platform-fee", match: /platform_fee|^books_stripe/, title: "Hone fees need a check", noun: ["payment", "payments"], impact: ["Hone's own fee is unclear.", "The studio's payment is a separate record. Compare the fee with Stripe."] },
  { key: "cards", match: /^(card_(?!change_notice)|client_card|payment_method|stripe_account)/, title: "Cards and Stripe accounts need a check", noun: RECORD, impact: ["Saving a card or taking a payment may not work.", "Open the studio and check its payment setup."] },
  { key: "payments", match: /^(session_payment|payment_charge|manual_fee|stuck_|visit_payment|payment_|deposit_|stripe_webhook)/, title: "Client payments need a check", noun: ["payment", "payments"], impact: ["A charge may have gone through.", "Compare it with Stripe first. Never charge again to find out."], link: ["Open payment review", "/admin/payments/manual-review"] },
  { key: "billing", match: /^(billing_|subscription_|held_|invoice_|signup_|hone_|admin_money|tax_|written_off)/, title: "Hone subscriptions need a check", noun: RECORD, impact: ["A studio's subscription may be out of step.", "Compare the subscription with Stripe. Studio access follows the record in Hone."], link: ["Open subscriptions", "/admin/subscriptions"] },
  { key: "texts", match: /^(sms_|twilio_)|_sms/, title: "Text messages failed", noun: ["message", "messages"], attempts: "failed attempt", impact: ["Clients may have missed a text.", "Check the studio's texting setup. Do not send the same text again before you know it failed."], link: ["Open texting", "/admin/texting-requests"] },
  { key: "reminders", match: /reminder|_zone/, title: "Appointment reminders had problems", noun: RECORD, impact: ["Some clients may have had no reminder.", "Check that the reminder job runs. Hone tries due reminders again by itself."], link: ["Open background jobs", "/admin/job-health"] },
  { key: "emails", match: /email|notification|terms_notice|confirmation|lead_alert|card_change_notice|^send_postcare|conversion_delivery/, title: "Emails failed or were not confirmed", noun: ["email", "emails"], attempts: "failed attempt", email: true, impact: ["Somebody may have missed an email.", "The visit or record itself is saved. Tell the person another way if it matters today."] },
  { key: "calendar", match: /calendar/, title: "Google Calendar did not sync", noun: ["studio", "studios"], impact: ["Hone's own calendar is right.", "Google may show old times. The studio can connect its calendar again in Settings."] },
  { key: "jobs", match: /^(job_health|cron_)|_purge|_sweep|retention/, title: "Background jobs did not finish", noun: ["job", "jobs"], impact: ["Work that runs by itself may be late.", "Open the job list and see which one has stopped."], link: ["Open background jobs", "/admin/job-health"] },
  { key: "photos", match: /image|photo/, title: "Treatment photos had problems", noun: ["photo", "photos"], impact: ["A studio may not see a photo.", "Hone staff cannot open the photo. Ask the studio to load the page again."] },
];
const RANK: Record<AttentionTone, number> = { danger: 0, warning: 1, info: 2 };
export const NOTES_KEY = "notes";
export const QUIET = new Set([NOTES_KEY, "tests"]);

const words = (event: string) => { const text = event.replace(/_/g, " ").trim(); return text.charAt(0).toUpperCase() + text.slice(1); };
export function causeOf({ event, severity }: Pick<AlertRow, "event" | "severity">): string {
  if (severity === "info") return NOTES_KEY;
  return CAUSES.find((cause) => cause.match.test(event))?.key ?? "other:" + event.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 100);
}
function causeFor(key: string, event: string): Cause {
  const known = CAUSES.find((cause) => cause.key === key);
  if (known) return known;
  if (key === NOTES_KEY) return { key, match: /^$/, title: "Notes for the record", noun: ["note", "notes"], impact: ["Nothing has to be done.", "Hone writes these down so that you can look them up later."] };
  return { key, match: /^$/, title: words(event), noun: RECORD, impact: ["Hone has no fixed advice for this one.", "Open the technical details, or ask an engineer."] };
}

export const OPERATIONS = "/admin/ops-alerts";
export const issueHref = (key: string, more: Record<string, string> = {}) => OPERATIONS + "?" + new URLSearchParams({ issue: key, ...more });

const HOUR = 3_600_000;
export function barsOf(times: readonly string[]): Bars | null {
  if (times.length < 2) return null;
  const sorted = [...times].sort();
  const first = Date.parse(sorted[0]!), last = Date.parse(sorted.at(-1)!);
  const from = Math.floor(first / HOUR), hours = Math.floor(last / HOUR) - from + 1;
  if (hours <= 12) {
    const label = (n: number) => new Date((from + n) * HOUR).toLocaleTimeString("en-US", { timeZone: REPORT_TIME_ZONE, hour: "numeric" });
    return { unit: "hour", values: Array.from({ length: hours }, (_, n) => ({ label: label(n), value: sorted.filter((at) => Math.floor(Date.parse(at) / HOUR) === from + n).length })) };
  }
  const end = dayOf(sorted.at(-1)!), start = dayOf(sorted[0]!);
  const days = Array.from({ length: 12 }, (_, n) => addDays(end, n - 11)).filter((day) => day >= start);
  return { unit: "day", values: days.map((key) => ({ label: new Date(key + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" }), value: sorted.filter((at) => dayOf(at) === key).length })) };
}

export type IssueRecord = { record: string; studioId: string | null; attempt: string | null; events: string[]; times: string[] };
export function recordsOf(alerts: readonly AlertRow[]): IssueRecord[] {
  return [...Map.groupBy(alerts, (alert) => alert.record)].map(([record, own]) => ({
    record, studioId: own[0]!.studioId, attempt: own.find((a) => a.attempt)?.attempt ?? null, events: [...new Set(own.map((a) => words(a.event)))], times: own.map((a) => a.at).sort(),
  })).sort((a, b) => b.times.at(-1)!.localeCompare(a.times.at(-1)!));
}

export const NO_STUDIO = "none";
export function alertIssues(alerts: readonly AlertRow[], names: Names): Issue[] {
  return [...Map.groupBy(alerts, causeOf)].map(([key, own]): Issue => {
    const cause = causeFor(key, own[0]!.event);
    const records = recordsOf(own);
    const byStudio = [...Map.groupBy(records, (r) => r.studioId ?? NO_STUDIO)].sort(([a, x], [b, y]) => Number(a === NO_STUDIO) - Number(b === NO_STUDIO) || y.length - x.length);
    const studios = byStudio.filter(([id]) => id !== NO_STUDIO).length;
    const times = own.map((a) => a.at).sort();
    const counted = countText(records.length, ...cause.noun), attempts = cause.attempts ?? "alert";
    const across = studios > 0 ? " across " + countText(studios, "studio") : "";
    return {
      key, tone: QUIET.has(key) ? "info" : own.some((a) => a.severity === "critical") ? "danger" : "warning", title: cause.title, short: cause.title,
      brief: counted + across, summary: countText(own.length, attempts) + across, facts: [counted, countText(own.length, attempts), ...(studios > 0 ? [countText(studios, "studio")] : [])],
      first: times[0]!, latest: times.at(-1)!, impact: { title: cause.impact[0], text: cause.impact[1] }, columns: ["Studio", cause.noun[1]],
      rows: byStudio.map(([id, list]) => ({ key: id, name: id === NO_STUDIO ? "Not tied to one studio" : names.get(id) ?? "A studio that was removed", cell: String(list.length), href: issueHref(key, { studio: id }) })),
      bars: barsOf(times), action: cause.link ? { label: cause.link[0], href: cause.link[1] } : null, alerts: own, noun: cause.noun, attempts, email: cause.email === true, figure: null,
    };
  });
}

type Fact = { title: string; short?: string; noun: [string, string]; cell: string; impact: [string, string]; action: [string, string] };
const FACTS: Record<string, Fact> = {
  held: { title: "Paid, but on hold", noun: ["purchase", "purchases"], cell: "Since", impact: ["Somebody paid and has no studio yet.", "Give the purchase a studio, or return the money."], action: ["Settle payments", "/admin/subscriptions#held"] },
  unpaid: { title: "Subscriptions past due", short: "Payments past due", noun: ["studio", "studios"], cell: "Owes", impact: ["Stripe tries the card again by itself.", "New bookings stop 7 days after the first failed payment. Records stay open to the studio."], action: ["Review billing", "/admin/subscriptions?show=past_due"] },
  ending: { title: "Access ending", noun: ["studio", "studios"], cell: "Ends", impact: ["New bookings stop on that day.", "Records are kept. Offer a plan if the studio wants to stay."], action: ["View studios", "/admin/studios?status=ending"] },
  ended: { title: "Access ended", noun: ["studio", "studios"], cell: "Ended", impact: ["New bookings have stopped.", "Records are kept. Offer a plan if the studio wants to come back."], action: ["View studios", "/admin/studios?status=ended"] },
  notice: { title: "Ending notices not sent", noun: ["owner", "owners"], cell: "State", impact: ["An owner does not know that access ends.", "Open the studio and send the notice again."], action: ["View studios", "/admin/studios?status=ending"] },
  mail: { title: "Invitation emails failed", noun: ["owner", "owners"], cell: "State", impact: ["An owner may not have the invitation.", "Check the address, then send the invitation again from the studio page."], action: ["View invitations", "/admin/onboarding"] },
  lapses: { title: "Invitations expiring", noun: ["studio owner", "studio owners"], cell: "Left", impact: ["Nothing is charged before an owner accepts.", "An expired invitation is replaced with a new one from the studio page."], action: ["View invitations", "/admin/onboarding"] },
  lapsed: { title: "Invitations expired", noun: ["owner", "owners"], cell: "Ended", impact: ["The owner can no longer accept.", "Send a new invitation if the studio still wants to start."], action: ["View invitations", "/admin/onboarding"] },
};
const ALONE: Record<string, [string, string]> = {
  stuck: ["A charge may have gone through.", "Compare it with Stripe first. Never charge again to find out."],
  reminders: ["Clients may miss a reminder.", "See the reminder scheduler under System checks on this page."],
  "lead-mail-off": ["You will not hear about new leads by email.", "The leads themselves are saved."],
  "lead-mail": ["You may have missed a new lead.", "The leads themselves are saved."],
  texting: ["A studio cannot text its clients yet.", "Approve or decline the request."],
  demo: ["Somebody asked to see Hone.", "Answer them, then mark the request as contacted."],
};
const dayText = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: REPORT_TIME_ZONE, month: "short", day: "numeric" });
const daysLeft = (iso: string, now: number) => { const days = Math.max(0, Math.ceil((Date.parse(iso) - now) / (24 * HOUR))); return days === 0 ? "Today" : countText(days, "day"); };

const withinText = (iso: string | undefined, now: number) => { const days = iso ? Math.ceil((Date.parse(iso) - now) / (24 * HOUR)) : 0; return days <= 2 ? "Within 48 hours" : `Within ${days} days`; };

export type Owed = ReadonlyMap<string, { cents: number | null; currency: string }>;
export const owedOf = (changes: Iterable<Pick<SubscriptionChange, "studioId" | "state" | "monthlyCents" | "currency">>): Owed =>
  new Map([...changes].filter((c) => c.state === "past_due").map((c) => [c.studioId, { cents: c.monthlyCents, currency: c.currency }]));
function owedSum(owed: Owed, studios: readonly (string | undefined)[]): string | null {
  const known = studios.map((id) => owed.get(id ?? ""));
  if (known.some((k) => !k || k.cents === null) || new Set(known.map((k) => k!.currency)).size !== 1) return null;
  return moneyText(known.reduce((sum, k) => sum + k!.cents!, 0));
}

export function factIssues(list: readonly Attention[], owed: Owed, now: number): Issue[] {
  return [...Map.groupBy(list, (item) => (item.kind && FACTS[item.kind] ? item.kind : item.key))].map(([key, items]): Issue => {
    const tone = items.reduce<AttentionTone>((worst, item) => (RANK[item.tone] < RANK[worst] ? item.tone : worst), "info");
    const times = items.flatMap((item) => item.facts.flatMap((fact) => fact.at ?? [])).sort();
    const base = { key, tone, bars: null, alerts: [], email: false, attempts: "", figure: null };
    const fact = FACTS[key];
    if (!fact) {
      const [item] = items as [Attention], [title, text] = ALONE[key] ?? ["", ""];
      const said = item.facts.map((f) => f.text).join(", ");
      return { ...base, title: item.title, short: item.title, brief: said, summary: said, facts: said ? [said] : [], first: times[0] ?? null, latest: null, impact: { title, text }, columns: ["", ""], rows: [], action: { label: "Open", href: item.href }, noun: RECORD };
    }
    const counted = countText(items.length, ...fact.noun);
    const left = key === "lapses" && times[0] ? daysLeft(times[0], now) : null;
    const sum = key === "unpaid" ? owedSum(owed, items.map((item) => item.studioId)) : null;
    const have = items.length === 1 ? "has" : "have";
    const cell = (item: Attention) => {
      const at = item.facts[0]?.at;
      if (key === "unpaid") return owedSum(owed, [item.studioId]) ?? "Unknown";
      if (key === "lapses") return at ? daysLeft(at, now) : "Unknown";
      return fact.cell === "State" ? item.facts[0]?.text ?? "" : at ? dayText(at) : "";
    };
    return {
      ...base, title: fact.title, short: fact.short ?? fact.title,
      brief: key === "unpaid" ? `${counted} ${items.length === 1 ? "owes" : "owe"} ${sum ?? "Hone"}` : left ? `${countText(items.length, "owner")} ${have} ${left === "Today" ? "until today" : left + " left"}` : counted,
      summary: key === "unpaid" ? `${counted} · ${sum ?? "An unknown sum"} outstanding` : left ? `${counted} ${have} ${left === "Today" ? "until today" : left + " left"}` : counted,
      facts: [counted, ...(key === "unpaid" ? [(sum ?? "Unknown sum") + " outstanding"] : left ? [left === "Today" ? "until today" : left + " left"] : [])],
      first: key === "lapses" ? null : times[0] ?? null, latest: null, impact: { title: fact.impact[0], text: fact.impact[1] }, columns: [key === "held" ? "Purchase" : "Studio", fact.cell],
      rows: items.map((item) => ({ key: item.key, name: item.title, cell: cell(item), href: item.href })), action: { label: fact.action[0], href: fact.action[1] }, noun: fact.noun,
      figure: key === "unpaid" ? { value: sum ?? "Unknown", note: counted } : key === "lapses" ? { value: String(items.length), note: withinText(times.at(-1), now) } : null,
    };
  });
}

export const sortIssues = (issues: readonly Issue[]): Issue[] => [...issues].sort((a, b) => RANK[a.tone] - RANK[b.tone] || Number(QUIET.has(a.key)) - Number(QUIET.has(b.key)) || (b.latest ?? "").localeCompare(a.latest ?? ""));

export type AttentionRow = { key: string; tone: AttentionTone; title: string; detail: string; action: string; href: string };
const LABEL: Record<string, string> = { receipts: "Review receipts", unpaid: "Review billing", lapses: "View alerts" };
export const attentionRows = (issues: readonly Issue[]): AttentionRow[] => issues.filter((issue) => !QUIET.has(issue.key)).map((issue) => ({
  key: issue.key, tone: issue.tone, title: issue.short, detail: issue.brief, action: LABEL[issue.key] ?? "Review", href: issue.key === "unpaid" ? issue.action!.href : issueHref(issue.key),
}));

export function sampleIssues(sample: Sample): Issue[] {
  const { book, receipts, invitations, alerts, issues } = sample;
  const now = Date.parse(book.now);
  const names = new Map(book.studios.map((s) => [s.id, s.name]));
  const sent = new Set(issues.receipts?.sent ?? []);
  const rows: AlertRow[] = [
    ...receipts.filter((r) => !sent.has(r.id)).flatMap((r) => r.attempts.map((at, n): AlertRow => ({ id: `${r.id}-${n + 1}`, at, event: "payment_receipt_send_failed_terminal", severity: "critical", studioId: r.studioId, record: r.id, attempt: r.id }))),
    ...alerts.map((a): AlertRow => ({ ...a, attempt: null })),
  ];
  const standing = standingAt(book, now);
  const late = [...standing.values()].filter((c) => c.state === "past_due");
  const facts: Attention[] = [
    ...late.map((c): Attention => ({ key: "unpaid" + c.studioId, kind: "unpaid", tone: "warning", title: names.get(c.studioId) ?? c.studioId, studioId: c.studioId, facts: [{ text: "Payment failed", at: c.at }], href: "/admin/studios/" + c.studioId })),
    ...invitations.map((i): Attention => ({ key: i.id, kind: "lapses", tone: "warning", title: i.studioName, facts: [{ text: "Not accepted yet, invitation ends", at: i.expiresAt }], href: "/admin/onboarding" })),
  ];
  const open = rows.filter((row) => { const closed = issues[causeOf(row)]?.closed; return !closed || row.at > closed.at; });
  return sortIssues([...alertIssues(open, names), ...factIssues(facts, owedOf(standing.values()), now)]);
}

const POINT = new Intl.DateTimeFormat("en-US", { timeZone: REPORT_TIME_ZONE, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const momentText = (iso: string) => POINT.format(new Date(iso));
export function agoText(iso: string, now: string): string {
  const minutes = Math.max(0, Math.round((Date.parse(now) - Date.parse(iso)) / 60_000));
  return minutes < 1 ? "Just now" : minutes < 60 ? minutes + " min ago" : minutes < 24 * 60 ? Math.floor(minutes / 60) + " h ago" : dayText(iso);
}
export const causeTitle = (key: string) => causeFor(key, key.replace(/^other:/, "")).title;
