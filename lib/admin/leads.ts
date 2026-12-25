import { one, type RawParams } from "./business/period";
import { readPage } from "./business/transactions";

export type DemoRequest = {
  id: string; name: string; email: string; practice_name: string | null; location: string | null; practice_type: string | null;
  practitioner_count: string | null; current_tool: string | null; status: string | null; created_at: string;
};
export type WaitlistSignup = { id: string; email: string; practice_name: string | null; created_at: string };
export type OwnerStudio = { id: string; name: string; owner_email: string };

export const LEAD_VIEWS = { open: "To answer", answered: "Answered", waitlist: "Waitlist" } as const;
export type LeadView = keyof typeof LEAD_VIEWS;
export const OUTCOMES = { yes: "Now a studio owner", no: "Not a studio owner" } as const;
export type LeadQuery = { view: LeadView; q: string; became: keyof typeof OUTCOMES | null; page: number };
export const LEAD_ROWS = 25;
export const LATE_DAYS = 2;
const DAY_MS = 86_400_000;

export function leadQuery(params: RawParams): LeadQuery {
  const pick = <T extends object>(name: string, of: T) => (Object.hasOwn(of, one(params[name])) ? (one(params[name]) as keyof T) : null);
  return { view: pick("view", LEAD_VIEWS) ?? "open", q: one(params.q).trim().slice(0, 100), became: pick("became", OUTCOMES), page: readPage(params.page) };
}
export function leadHref({ view, q, became, page }: Partial<LeadQuery>): string {
  const params = new URLSearchParams();
  if (view && view !== "open") params.set("view", view);
  if (q) params.set("q", q);
  if (became) params.set("became", became);
  if (page && page > 1) params.set("page", String(page));
  const text = params.toString();
  return "/admin/leads" + (text ? "?" + text : "");
}

export type Lead = { id: string; name: string | null; email: string; practice: string | null; about: string; at: string; days: number; studio: OwnerStudio | null };
const TYPES: Record<string, string> = { electrolysis: "Electrolysis", laser: "Laser", both: "Electrolysis and laser" };
const people = (count: string | null) => (count ? (count === "1" ? "1 practitioner" : count + " practitioners") : null);
const mail = (email: string) => email.trim().toLowerCase();

export type LeadList = { lists: Record<LeadView, Lead[]>; late: number; recent: number; became: number };
export function leadList(demos: readonly DemoRequest[], signups: readonly WaitlistSignup[], studios: readonly OwnerStudio[], now: number): LeadList {
  const owned = new Map(studios.map((s) => [mail(s.owner_email), s]));
  const days = (at: string) => Math.max(0, Math.floor((now - Date.parse(at)) / DAY_MS));
  const demo = (r: DemoRequest): Lead => ({
    id: r.id, name: r.name, email: r.email, practice: r.practice_name, at: r.created_at, days: days(r.created_at), studio: owned.get(mail(r.email)) ?? null,
    about: [r.location, r.practice_type ? TYPES[r.practice_type] ?? r.practice_type : null, people(r.practitioner_count), r.current_tool ? "Uses " + r.current_tool : null].filter(Boolean).join(", "),
  });
  const lists: LeadList["lists"] = {
    open: demos.filter((r) => r.status !== "contacted").map(demo), answered: demos.filter((r) => r.status === "contacted").map(demo),
    waitlist: signups.map((r) => ({ id: r.id, name: null, email: r.email, practice: r.practice_name, at: r.created_at, days: days(r.created_at), studio: owned.get(mail(r.email)) ?? null, about: "" })),
  };
  for (const list of Object.values(lists)) list.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));
  const all = Object.values(lists).flat();
  return {
    lists, late: lists.open.filter((lead) => lead.days >= LATE_DAYS).length, recent: all.filter((lead) => lead.days < 30).length,
    became: new Set(all.filter((lead) => lead.studio).map((lead) => mail(lead.email))).size,
  };
}

export function findLeads(list: readonly Lead[], { q, became, page }: LeadQuery) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = list.filter((lead) => {
    const text = [lead.name, lead.email, lead.practice, lead.about, lead.studio?.name].join(" ").toLowerCase();
    return words.every((word) => text.includes(word)) && (!became || (became === "yes") === (lead.studio !== null));
  });
  const pages = Math.max(1, Math.ceil(found.length / LEAD_ROWS));
  const at = Math.min(page, pages);
  return { shown: found.slice((at - 1) * LEAD_ROWS, at * LEAD_ROWS), total: found.length, page: at, pages };
}
