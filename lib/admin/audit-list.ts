import { readPage } from "./business/transactions";
import { endOfDay, isDay, one, startOfDay, type RawParams } from "./business/period";

type Area = "studios" | "access" | "agreements" | "money" | "taxes" | "operations" | "texting" | "leads" | "terms" | "support" | "settings";
export const AREAS: Record<Area, string> = {
  studios: "Studios and invitations", access: "Access and closing", agreements: "Plans and offers", money: "Subscriptions and money", taxes: "Taxes", operations: "Problems and receipts",
  texting: "Texting", leads: "Demo requests", terms: "Terms notice", support: "Support access", settings: "Rollouts and sign-up",
};

const ACTIONS: Record<string, readonly [Area, string]> = {
  studio_created: ["studios", "Created a studio"],
  studio_draft_saved: ["studios", "Saved a studio draft"],
  studio_draft_discarded: ["studios", "Discarded a studio draft"],
  studio_invitation_queued: ["studios", "Sent an invitation to an owner"],
  studio_invitation_retried: ["studios", "Tried an owner invitation again"],
  studio_invitation_withdrawn: ["studios", "Withdrew an owner invitation"],
  owner_invitation_renewed: ["studios", "Sent a new owner invitation"],
  welcome_email_resent: ["studios", "Sent the welcome email again"],
  booking_link_checked: ["studios", "Checked a booking link"],
  booking_page_reviewed: ["studios", "Reviewed a booking page"],
  studio_member_removed: ["studios", "Removed a person from a studio"],
  pending_invitation_revoked_on_purchase: ["studios", "Withdrew an open invitation after a purchase"],
  studio_suspended: ["access", "Suspended a studio"],
  studio_archived: ["access", "Archived a studio"],
  studio_reinstated: ["access", "Opened a studio again"],
  studio_access_notice_queued: ["access", "Prepared the owner's email about access"],
  studio_access_ending_started: ["access", "Set an end date for free access"],
  studio_access_ending_withdrawn: ["access", "Withdrew the end of free access"],
  studio_access_ending_resent: ["access", "Sent the notice about free access again"],
  studio_deletion_requested: ["access", "Asked for a studio to be deleted"],
  studio_deletion_approved: ["access", "Approved a deletion request"],
  studio_deletion_declined: ["access", "Declined a deletion request"],
  studio_deletion_withdrawn: ["access", "Withdrew a deletion request"],
  studio_agreement_revised: ["agreements", "Changed an agreement"],
  studio_agreement_accepted: ["agreements", "Accepted an agreement"],
  studio_free_access_extended: ["agreements", "Extended free access"],
  studio_offer_made: ["agreements", "Made an offer"],
  studio_offer_withdrawn: ["agreements", "Withdrew an offer"],
  studio_offer_price_retried: ["agreements", "Tried an offer price again"],
  billing_pause_asked: ["money", "Asked to pause billing"],
  billing_pause_paused: ["money", "Paused billing"],
  billing_pause_resuming: ["money", "Started billing again"],
  billing_pause_ended: ["money", "Ended a billing pause"],
  billing_pause_failed: ["money", "Could not change the billing pause"],
  held_purchase_settled: ["money", "Settled a held purchase"],
  hone_money_compared: ["money", "Compared the money record with Stripe"],
  hone_business_exported: ["money", "Exported business figures"],
  platform_fee_exemption_recorded: ["money", "Recorded a platform fee exemption"],
  platform_fee_exemption_ended: ["money", "Ended a platform fee exemption"],
  front_desk_seats_granted: ["money", "Added front desk seats"],
  front_desk_seats_revoked: ["money", "Removed front desk seats"],
  front_desk_seats_withdrawn: ["money", "Removed front desk seats of a plan"],
  sample_data_load: ["money", "Loaded the sample data"],
  sample_data_remove: ["money", "Removed the sample data"],
  invoice_tax_reviewed: ["taxes", "Reviewed the tax of an invoice"],
  tax_registration_reviewed: ["taxes", "Reviewed a tax registration"],
  studio_tax_rules_recorded: ["taxes", "Recorded a studio's tax rules"],
  issue_resolved: ["operations", "Closed a group of alerts"],
  issue_reopened: ["operations", "Opened a group of alerts again"],
  ops_alert_resolved: ["operations", "Closed an alert"],
  receipt_sent_again: ["operations", "Sent a payment receipt again"],
  sms_shared_number_decided: ["texting", "Answered a texting request"],
  shared_texting_switched: ["texting", "Opened or closed texting for Canada"],
  studio_texts_paused: ["texting", "Paused or resumed a studio's texts"],
  demo_request_contacted: ["leads", "Marked a demo request as answered"],
  platform_lead_alert_retried: ["leads", "Tried a lead alert again"],
  terms_notice_choice: ["terms", "Chose who gets the Terms notice"],
  terms_notice_queued: ["terms", "Prepared the Terms notice"],
  terms_notice_sent: ["terms", "Sent the Terms notice"],
  terms_notice_delivery_read: ["terms", "Read the delivery of the Terms notice"],
  support_access_requested: ["support", "Asked for support access"],
  support_access_withdrawn: ["support", "Withdrew a support request"],
  support_access_allowed: ["support", "Allowed support access"],
  support_access_refused: ["support", "Refused support access"],
  support_access_stopped: ["support", "Ended support access"],
  platform_rollout_mode_set: ["settings", "Changed a rollout"],
  platform_rollout_studio_added: ["settings", "Added a studio to a rollout"],
  platform_rollout_studio_removed: ["settings", "Removed a studio from a rollout"],
  auth_signup_self_serve_changed: ["settings", "Changed who can sign up"],
};
const words = (key: string) => { const text = key.replace(/_/g, " ").trim(); return text.charAt(0).toUpperCase() + text.slice(1); };
export const actionLabel = (action: string): string => (Object.hasOwn(ACTIONS, action) ? ACTIONS[action]![1] : words(action));

export const OUTCOMES = {
  succeeded: { label: "Done", tone: "success" }, failed: { label: "Failed", tone: "danger" }, blocked: { label: "Refused", tone: "warning" }, started: { label: "Started", tone: "neutral" },
} as const;
export type Outcome = keyof typeof OUTCOMES;

export const AUDIT_PAGE = 50;
export type AuditQuery = { q: string; area: Area | null; outcome: Outcome | null; from: string; to: string; studio: string; page: number };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function auditQuery(params: RawParams): AuditQuery {
  const pick = <T extends object>(name: string, of: T) => (Object.hasOwn(of, one(params[name])) ? (one(params[name]) as keyof T) : null);
  const day = (name: string) => (isDay(one(params[name])) ? one(params[name]) : "");
  return { q: one(params.q).trim().slice(0, 100), area: pick("area", AREAS), outcome: pick("outcome", OUTCOMES), from: day("from"), to: day("to"), studio: UUID.test(one(params.studio)) ? one(params.studio) : "", page: readPage(params.page) };
}
export function auditHref(query: Partial<AuditQuery>): string {
  const params = new URLSearchParams();
  for (const name of ["q", "area", "outcome", "from", "to", "studio"] as const) if (query[name]) params.set(name, query[name]);
  if (query.page && query.page > 1) params.set("page", String(query.page));
  const text = params.toString();
  return "/admin/audit" + (text ? "?" + text : "");
}
export const isFiltered = (query: AuditQuery): boolean => auditHref({ ...query, page: 1 }) !== "/admin/audit";

export type AuditFilter = { actions: string[] | null; outcome: string | null; since: string | null; before: string | null; studio: string | null; any: string | null };
// Security: the search text becomes part of a filter expression, so only plain characters pass.
const NOTHING = "id.is.null";
export const searchText = (q: string): string => q.replace(/[^\p{L}\p{N}@.+' -]/gu, "").trim();
export function auditFilter(query: AuditQuery, studios: readonly string[]): AuditFilter {
  const text = searchText(query.q);
  const lower = text.toLowerCase();
  const said = Object.keys(ACTIONS).filter((action) => lower !== "" && ACTIONS[action]![1].toLowerCase().includes(lower));
  return {
    actions: query.area ? Object.keys(ACTIONS).filter((action) => ACTIONS[action]![0] === query.area) : null,
    outcome: query.outcome, studio: query.studio || null,
    since: query.from ? new Date(startOfDay(query.from)).toISOString() : null, before: query.to ? new Date(endOfDay(query.to)).toISOString() : null,
    any: query.q === "" ? null : text === "" ? NOTHING : [
      `actor_email.ilike."*${text}*"`, `action.ilike."*${text.replace(/ /g, "_")}*"`,
      ...(said.length ? [`action.in.(${said.join(",")})`] : []), ...(studios.length ? [`studio_id.in.(${studios.join(",")})`] : []),
    ].join(","),
  };
}

export const whoText = ({ actorEmail, actorRole }: { actorEmail: string | null; actorRole: string | null }): string =>
  actorRole === "owner" ? "Studio owner" : actorRole === "billing" ? "Hone billing" : actorEmail ?? (actorRole === "operator" ? "Database operator" : "Not recorded");

const VALUES: Record<string, string> = { command_failed: "The database did not answer", not_allowed: "Not allowed" };
export function detailRows(metadata: Record<string, unknown>): [string, string][] {
  return Object.entries(metadata).filter(([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")
    .map(([key, v]) => [words(key), v === true ? "Yes" : v === false ? "No" : VALUES[String(v)] ?? (typeof v === "string" && /^[a-z]+(_[a-z]+)+$/.test(v) ? words(v) : String(v))]);
}
