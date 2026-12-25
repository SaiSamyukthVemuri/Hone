import type { StatusTone } from "@/components/ui/status-pill";
import type { InkTone } from "@/components/admin/kit";
import { EMPTY_FORM, offerFields, type StudioForm } from "@/lib/commercial/offer";
import { buildStatement } from "@/lib/commercial/statement";
import { PLANS } from "@/lib/subscriptions/plans";
import type { StudioRole } from "./business/definitions";
import { countText, moneyText } from "./business/format";
import { dayOf, shortDay } from "./business/period";
import type { Sample } from "./business/sample";
import { standingAt } from "./business/definitions";
import { closedAs, type Lifecycle } from "./lifecycle";

export const CONTROLS = {
  offer: { title: "Change offer", text: "Prepare a new price for the owner to accept.", action: "Edit offer" },
  pause: { title: "Pause billing", text: "Keep studio access in place.", action: "Review" },
  member: { title: "Remove a team member", text: "Remove access to this studio only.", action: "Choose user" },
  suspend: { title: "Suspend studio access", text: "Review sign-ins, booking and billing first.", action: "Review" },
  archive: { title: "Archive studio", text: "Keep records for future retrieval.", action: "Review" },
  delete: { title: "Request permanent deletion", text: "Requires a retention check and second approval.", action: "Request" },
} as const;
export type ControlKey = keyof typeof CONTROLS;
export const readControl = (value: unknown): ControlKey | null => (typeof value === "string" && Object.hasOwn(CONTROLS, value) ? (value as ControlKey) : null);

export type Label = { label: string; tone: StatusTone };
export type Fact = { value: string; note: string; tone?: InkTone };
export type Seats = { used: number; limit: number | null };
export type TeamMember = { id: string; kind: "practitioner" | "receptionist"; role: StudioRole; name: string; email: string | null };
export type Impact = { team: number; appointments: number; reminders: number; clients: number; charts: number; unpaidInvoices: number; subscriptionRuns: boolean };
export type Closure = { id: string; kind: "suspended" | "archived"; billing: "pause" | "continue" | "none"; reason: string; at: string; by: string; told: boolean };
export type Pause = { state: "asked" | "paused" | "resuming"; reason: string; at: string };
export type Deletion = { id: string; state: "requested" | "approved"; reason: string; keepUntil: string; note: string; at: string; by: string; mine: boolean };
export type Payment = { id: string; at: string; text: string; status: string };
export type WaitingOffer = { id: string; headline: string; at: string };
export type Issue = { key: string; title: string; detail: string; href: string };
export type StudioPage = {
  id: string; name: string; sample: boolean; now: string;
  owner: { name: string | null; email: string }; facts: string[]; createdAt: string; lastActivityAt: string | null | "unknown";
  access: Label; billing: Label; rate: Fact; renewal: Fact; practitioners: Seats; receptionists: Seats;
  team: TeamMember[]; impact: Impact | null; closure: Closure | null; pause: Pause | null; deletion: Deletion | null;
  offer: WaitingOffer | null; priceWaiting: boolean;
  payments: Payment[] | null; issues: Issue[]; canPause: boolean; approvers: number; unread: string[];
};

export const isSampleStudio = (id: string) => /^sample-studio-[a-z0-9]{3}$/.test(id);

export function accessLabel(closure: Pick<Closure, "kind"> | null, open: Label): Label {
  if (closure?.kind === "suspended") return { label: "Suspended", tone: "danger" };
  if (closure?.kind === "archived") return { label: "Archived", tone: "neutral" };
  return open;
}
export const freeAccessNote = (lifecycle: Lifecycle) =>
  (!lifecycle.stopsAt || closedAs(lifecycle) ? "Nothing to renew" : `Free access ${lifecycle.key === "ended" ? "ended" : "ends"} ${shortDay(dayOf(lifecycle.stopsAt))}`);
export function seatNote({ used, limit }: Seats, full = "All seats in use"): string {
  if (limit === null) return "No limit set";
  if (limit === 0) return "Not in this plan";
  return used > limit ? `${used - limit} over the limit` : used === limit ? full : countText(limit - used, "seat") + " free";
}

const PLACES = [["Vancouver, British Columbia", "Pacific time"], ["Chicago, Illinois", "Central time"], ["Halifax, Nova Scotia", "Atlantic time"], ["Denver, Colorado", "Mountain time"], ["Toronto, Ontario", "Eastern time"], ["Seattle, Washington", "Pacific time"], ["Boston, Massachusetts", "Eastern time"]] as const;
const FIRST = ["Avery", "Blake", "Casey", "Devon", "Ellis", "Frankie", "Gray", "Harper", "Indra", "Jules"];
const LAST = ["Stone", "Rivers", "Field", "Marsh", "Wood", "Lake", "Hill"];
const numberOf = (id: string) => Number(id.replace(/\D/g, "")) || 0;
export const samplePerson = (key: string) => { const n = numberOf(key); return { name: `${FIRST[n % 10]} ${LAST[n % 7]}`, email: `person${n}@example.test` }; };
export const samplePlace = (id: string, name: string) => (name === "Linden Studio" ? PLACES[4] : PLACES[(numberOf(id) + (id.includes("f") ? 3 : 0)) % PLACES.length]!);

export function sampleImpact(sample: Sample, id: string): Impact {
  const { book } = sample;
  const studio = book.studios.find((s) => s.id === id)!;
  const n = numberOf(id);
  const change = standingAt(book, Date.parse(book.now)).get(id);
  const visits = studio.name === "Linden Studio" ? 18 : studio.access === "none" ? 0 : 6 + ((n * 7) % 23);
  return {
    team: book.people!.filter((p) => p.studioId === id).length, appointments: visits, reminders: Math.floor((visits * 2) / 3), clients: 40 + ((n * 13) % 90), charts: 90 + ((n * 31) % 400),
    unpaidInvoices: change?.state === "past_due" ? 1 : 0, subscriptionRuns: Boolean(change && change.state !== "ended"),
  };
}

export function sampleOfferForm(sample: Sample, id: string): { form: StudioForm; subscriber: boolean } | null {
  const studio = sample.book.studios.find((s) => s.id === id);
  if (!studio) return null;
  const change = standingAt(sample.book, Date.parse(sample.book.now)).get(id);
  const plan = change ? (change.plan === "studio" ? "studio" : "solo") : "studio";
  const subscriber = Boolean(change && change.state !== "ended");
  const waiting = sample.states[id]?.offer;
  return {
    subscriber,
    form: { ...EMPTY_FORM, name: studio.name, slug: "sample", timezone: "America/Toronto", plan, ...(subscriber ? { arrangement: "one_dollar", duration: "ongoing" } : {}), ...(waiting ? offerFields(waiting) : {}) },
  };
}

export function sampleStudioPage(sample: Sample, id: string, approvers: number): StudioPage | null {
  const { book, states, receipts } = sample;
  const studio = book.studios.find((s) => s.id === id);
  if (!studio) return null;
  const state = states[id] ?? {};
  const change = standingAt(book, Date.parse(book.now)).get(id) ?? null;
  const running = change && change.state !== "ended" ? change : null;
  const people = book.people!.filter((p) => p.studioId === id);
  const team = people.map((p): TeamMember => ({ id: p.key, kind: p.role === "receptionist" ? "receptionist" : "practitioner", role: p.role, ...samplePerson(p.key) }));
  const plan = change ? (change.plan === "studio" ? "studio" : "solo") : "studio";
  const [place, zone] = samplePlace(id, studio.name);
  const price = running?.monthlyCents ?? 0;
  const impact = sampleImpact(sample, id);
  const failed = sample.issues.receipts?.closed ? 0 : receipts.filter((r) => r.studioId === id && !sample.issues.receipts?.sent?.includes(r.id)).length;
  const closure = state.closure ? { id: "sample-closure", told: true, ...state.closure } : null;
  const payments = book.entries.filter((e) => e.studioId === id && e.source === "subscription").sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6);
  return {
    id, name: studio.name, sample: true, now: book.now, owner: samplePerson(team.find((p) => p.role === "owner")?.id ?? id),
    facts: [studio.access === "internal" ? "Internal studio" : PLANS[plan].label + " plan", place, zone], createdAt: studio.createdAt,
    lastActivityAt: people.map((p) => p.lastUsedAt).filter((at) => at !== null).sort().at(-1) ?? null,
    access: accessLabel(closure, studio.access === "none" ? { label: "Access ended", tone: "neutral" } : { label: "Access active", tone: "success" }),
    billing: state.pause || change?.state === "paused" ? { label: "Billing paused", tone: "warning" } : change?.state === "past_due" ? { label: "Payment failed", tone: "danger" }
      : running ? { label: "Paid", tone: "info" } : change ? { label: "Canceled", tone: "neutral" } : { label: studio.access === "internal" ? "Internal" : "Free", tone: "neutral" },
    rate: running ? { value: moneyText(price) + " / mo", note: `${PLANS[plan].label} plan in USD` } : { value: "$0", note: change ? "Subscription ended" : studio.trialUntil ? "Free until " + shortDay(dayOf(studio.trialUntil)) : "Free access" },
    renewal: state.pause || change?.state === "paused" ? { value: "Paused", note: "Nothing is charged", tone: "warn" } : change?.endsAt ? { value: shortDay(dayOf(change.endsAt)), note: "Ends, no renewal", tone: "warn" }
      : change?.state === "past_due" ? { value: "Past due", note: "The last payment failed", tone: "bad" } : studio.renewsAt ? { value: shortDay(dayOf(studio.renewsAt)), note: "Auto-renew on", tone: "good" } : { value: "None", note: "Nothing to renew" },
    practitioners: { used: team.filter((p) => p.kind === "practitioner").length, limit: change ? PLANS[plan].practitionerLimit : null }, receptionists: { used: team.filter((p) => p.kind === "receptionist").length, limit: change ? PLANS[plan].receptionistLimit : null },
    team, impact, closure, pause: state.pause ? { state: "paused", ...state.pause } : null, deletion: state.deletion ? { id: "sample-request", mine: true, ...state.deletion } : null,
    payments: payments.map((e) => ({ id: e.id, at: e.at, text: moneyText(e.totalCents, { exact: true }) + " " + e.currency, status: e.kind === "refund" ? "Refunded" : "Paid" })),
    issues: [
      ...(failed ? [{ key: "receipts", title: countText(failed, "receipt email") + " failed", detail: "The payments succeeded.", href: "/admin/ops-alerts?issue=receipts&studio=" + id }] : []),
      ...(change?.state === "past_due" ? [{ key: "unpaid", title: "Payment past due", detail: `${moneyText(price)} is owed.`, href: "/admin/subscriptions?show=past_due" }] : []),
    ],
    offer: state.offer ? { id: "sample-offer", headline: buildStatement(state.offer, true, running ? "subscriber" : "current").headline, at: state.offer.at } : null, priceWaiting: false,
    canPause: true, approvers, unread: [],
  };
}
