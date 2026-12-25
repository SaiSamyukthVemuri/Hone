import { matches } from "../studio-find";
import { isPaying, subscriptionRows, SUBSCRIPTION_GROUPS, type Book, type Standing, type SubscriptionChange, type SubscriptionGroup, type SubscriptionRow } from "./definitions";
import { dayOf, one, shortDay, type RawParams } from "./period";
import { readPage } from "./transactions";

export const GROUP_NAME: Record<SubscriptionGroup, string> = {
  paying: "Paying", past_due: "Past due", paused: "Paused", free: "Free", canceled: "Cancelled", renewing: "Auto-renewing", ending: "Scheduled to end", left: "Left in the period", trial: "Trial", grandfathered: "Grandfathered", internal: "Internal",
};
export type SubscriptionQuery = { show: SubscriptionGroup; q: string; page: number };
export const readSubscriptionQuery = (params: RawParams): SubscriptionQuery =>
  ({ show: SUBSCRIPTION_GROUPS.find((g) => g === one(params.show)) ?? "paying", q: one(params.q).trim().slice(0, 100), page: readPage(params.page) });

// Constraint: a past figure counts studios that are removed or Hone's own today, so its list does too.
function counted(change: SubscriptionChange, lost: ReadonlySet<string>): SubscriptionGroup[] {
  const { state, endsAt } = change;
  const now: SubscriptionGroup[] = state === "past_due" || state === "paused" ? [state] : isPaying(change) ? ["paying", endsAt ? "ending" : "renewing"] : [];
  return lost.has(change.studioId) ? [...now, "left"] : now;
}
const PAID: readonly SubscriptionGroup[] = ["paying", "past_due", "paused", "left"];
const isGiven = ({ groups, change }: SubscriptionRow) => !change || groups.includes("free") || (groups.includes("internal") && !groups.some((g) => PAID.includes(g)));
export const studioWord = (row: SubscriptionRow): string | null => (row.removed ? "No longer in Hone" : row.studio.access === "internal" && !isGiven(row) ? "Hone's own today" : null);
export function planName(row: SubscriptionRow): string {
  if (isGiven(row)) return row.studio.access === "internal" ? "Hone's own" : "Free access";
  const plan = row.change!.plan === "studio" ? "Studio" : "Solo";
  return row.change!.monthlyCents === 100 ? plan + " · $1 offer" : plan;
}
export type Renews = { label: string; tone: "success" | "warning" | "danger" | "neutral" };
export function renewalOf(row: SubscriptionRow): Renews {
  if (isGiven(row)) return { label: "Free", tone: "neutral" };
  const { state, endsAt } = row.change!;
  if (state === "ended") return { label: "Cancelled", tone: "neutral" };
  if (state === "paused") return { label: "Paused", tone: "danger" };
  if (state === "past_due") return { label: "Payment failed", tone: "danger" };
  return endsAt ? { label: "Ending", tone: "warning" } : { label: "On", tone: "success" };
}
function nextAt(row: SubscriptionRow): string | null {
  if (isGiven(row)) return row.studio.trialUntil;
  return row.change!.state === "active" ? row.change!.endsAt ?? row.studio.renewsAt : row.change!.at;
}
export function nextDate(row: SubscriptionRow, today: string): string {
  const at = nextAt(row);
  const day = at && dayOf(at);
  const text = day && (Math.abs(Date.parse(day) - Date.parse(today)) > 200 * 86_400_000 ? `${shortDay(day)}, ${day.slice(0, 4)}` : shortDay(day));
  if (isGiven(row)) return text ? "Free until " + text : "No end date";
  if (!text) return "Unknown";
  const { state, endsAt } = row.change!;
  return (state === "ended" ? "Ended " : state !== "active" ? "Since " : endsAt ? "Ends " : "Renews ") + text;
}
export const monthlyOf = (row: SubscriptionRow): number | null => (isGiven(row) ? 0 : row.change!.monthlyCents);

export type SubscriptionList = { rows: SubscriptionRow[]; counts: Record<SubscriptionGroup, number> };
export function subscriptionList(book: Book, at: Standing, { show, q }: SubscriptionQuery, lost: readonly string[]): SubscriptionList {
  const left = new Set(lost);
  const known = new Set(book.studios.map((s) => s.id));
  const removed = [...at.values()].filter((c) => !known.has(c.studioId)).map((change): SubscriptionRow => ({
    removed: true, change, groups: counted(change, left),
    studio: { id: change.studioId, name: "Removed studio", access: "none", grandfathered: false, trialUntil: null, country: null, region: null, createdAt: "", renewsAt: null, subscription: null },
  }));
  const all = [...subscriptionRows(book, at).map((r): SubscriptionRow =>
    r.studio.access === "internal" && r.change ? { ...r, groups: [...r.groups, ...counted(r.change, left)] } : left.has(r.studio.id) ? { ...r, groups: [...r.groups, "left"] } : r), ...removed];
  const order = show === "canceled" || show === "left" ? -1 : 1;
  const rows = all.filter((r) => r.groups.includes(show) && matches(r.studio.name, q))
    .sort((a, b) => order * (nextAt(a) ?? "9").localeCompare(nextAt(b) ?? "9") || a.studio.name.localeCompare(b.studio.name));
  return { rows, counts: Object.fromEntries(SUBSCRIPTION_GROUPS.map((g) => [g, all.filter((r) => r.groups.includes(g)).length])) as SubscriptionList["counts"] };
}
