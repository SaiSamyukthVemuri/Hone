import "server-only";

import { createHash } from "node:crypto";
import { clientSelfServicePolicyFromStudio } from "@/lib/booking/client-self-service-policy";
import { NON_FINANCE_FORM_TYPES } from "@/lib/consent/queries";
import { isMissingColumnError } from "@/lib/db/missing-column";
import { consentRowNeedsAttention, consentRowState } from "@/lib/consent/signature-status";
import { INTAKE_CONSENT_COLLECTED_FORM_TYPES } from "@/lib/intake/consent-forms";
import { emailConsentRequestReference } from "@/lib/email/booking-reference";
import { studioClientContactEmail, studioEmailIdentity, type StudioEmailIdentity } from "@/lib/email/studio-identity";
import { buildConsentRequestEmail } from "@/lib/email/templates/consent-request";

export const CONSENT_REQUEST_TEMPLATE_KEY = "consent_request";

export type ConsentRequestOutcome =
  | "sent"
  | "send_failed"
  | "not_enabled"
  | "not_permitted"
  | "client_not_found"
  | "client_archived"
  | "no_email"
  | "nothing_to_sign"
  | "no_link"
  | "not_signable"
  | "rate_limited"
  | "duplicate"
  | "suppressed"
  | "claim_failed"
  | "read_failed";

export type ConsentRequestResult =
  | { outcome: "sent"; link: "intake" | "portal"; formCount: number; leftOut: number }
  | { outcome: Exclude<ConsentRequestOutcome, "sent"> };

type Rows = { data: unknown; error: unknown };
type Query = PromiseLike<Rows> & {
  select: (c: string) => Query;
  eq: (c: string, v: unknown) => Query;
  in: (c: string, v: readonly unknown[]) => Query;
  is: (c: string, v: null) => Query;
  gt: (c: string, v: string) => Query;
  order: (c: string, o: { ascending: boolean }) => Query;
  limit: (n: number) => Query;
  maybeSingle: () => PromiseLike<Rows>;
};
type AdminLike = {
  from: (table: string) => Query;
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type ConsentRequestDeps = {
  enabled: boolean;
  admin: AdminLike;
  appOrigin: string;
  now: () => Date;
  intakeUrl: (intakeId: string) => string;
  stampIntake: (intakeId: string) => Promise<void>;
  rateLimit: () => Promise<{ allowed: boolean }>;
  send: (opts: { to: string; subject: string; html: string; text: string; studioIdentity?: StudioEmailIdentity }) => Promise<{ ok: boolean }>;
};

export type ConsentRequestInput = {
  studioId: string;
  clientId: string;
  actor: { role: string | null | undefined; active: boolean };
};

export function canAskClientToSign(actor: ConsentRequestInput["actor"]): boolean {
  return actor.active === true && actor.role === "owner";
}

export function consentRequestDedupeKey(clientId: string, forms: ReadonlyArray<{ id: string; version: number }>): string {
  const list = forms.map((f) => `${f.id}@${f.version}`).sort().join(",");
  return `consent_request:${clientId}:${createHash("sha256").update(list, "utf8").digest("hex")}`;
}

type NeedForm = { id: string; title: string; version: number; formType: string; updated: boolean };

const INTAKE_FORM_TYPES: ReadonlySet<string> = new Set(INTAKE_CONSENT_COLLECTED_FORM_TYPES);

// Constraint: list only forms the linked page presents; the portal cannot take a re-sign.
export function chooseConsentRequestLink(
  forms: ReadonlyArray<NeedForm>,
  options: { intake: boolean; portal: boolean },
): { link: "intake" | "portal"; forms: NeedForm[] } | "no_link" | "not_signable" {
  if (!options.intake && !options.portal) return "no_link";
  const intake = options.intake ? forms.filter((f) => INTAKE_FORM_TYPES.has(f.formType)) : [];
  const portal = options.portal ? forms.filter((f) => !f.updated) : [];
  if (intake.length === 0 && portal.length === 0) return "not_signable";
  return intake.length >= portal.length ? { link: "intake", forms: intake } : { link: "portal", forms: portal };
}

class ReadFailed extends Error {}

function rows(r: Rows): Record<string, unknown>[] {
  if (r.error || !Array.isArray(r.data)) throw new ReadFailed();
  return r.data as Record<string, unknown>[];
}

function one(r: Rows): Record<string, unknown> | null {
  if (r.error) throw new ReadFailed();
  return (r.data as Record<string, unknown> | null) ?? null;
}

function dateLabel(startsAt: unknown, timezone: unknown): string | null {
  if (typeof startsAt !== "string") return null;
  const d = new Date(startsAt);
  if (Number.isNaN(d.getTime())) return null;
  const tz = typeof timezone === "string" && timezone ? timezone : "UTC";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric" }).format(d);
  } catch {
    return null;
  }
}

const STUDIO_COLUMNS = "id, name, slug, timezone, owner_email, postcare_contact_email";
const STUDIO_SWITCH_COLUMNS = ["client_portal_enabled", "client_cancellation_enabled", "client_reschedule_enabled", "studio_managed_appointments"];

// Constraint: a self-service switch column may not exist yet; a missing switch keeps its default.
async function readStudio(admin: ConsentRequestDeps["admin"], studioId: string): Promise<Record<string, unknown> | null> {
  const full = await admin.from("studios").select(`${STUDIO_COLUMNS}, ${STUDIO_SWITCH_COLUMNS.join(", ")}`).eq("id", studioId).maybeSingle();
  if (!full.error || !STUDIO_SWITCH_COLUMNS.some((c) => isMissingColumnError(full.error as { code?: string; message?: string }, c))) return one(full);
  return one(await admin.from("studios").select(STUDIO_COLUMNS).eq("id", studioId).maybeSingle());
}

export async function requestConsentSignatures(
  input: ConsentRequestInput,
  deps: ConsentRequestDeps,
): Promise<ConsentRequestResult> {
  if (!deps.enabled) return { outcome: "not_enabled" };
  if (!canAskClientToSign(input.actor)) return { outcome: "not_permitted" };
  const { admin } = deps;
  const { studioId, clientId } = input;

  let studio: Record<string, unknown> | null;
  let client: Record<string, unknown> | null;
  let forms: NeedForm[];
  let intake: Record<string, unknown> | null;
  try {
    studio = await readStudio(admin, studioId);
    client = one(await admin.from("clients").select("id, email, archived_at")
      .eq("studio_id", studioId).eq("id", clientId).maybeSingle());
    if (!studio || !client) return { outcome: "client_not_found" };
    if (client.archived_at) return { outcome: "client_archived" };

    const templates = rows(await admin.from("consent_form_templates").select("id, title, form_type, version")
      .eq("studio_id", studioId).eq("status", "active").eq("is_live", true).in("form_type", NON_FINANCE_FORM_TYPES))
      .filter((t) => t.form_type !== "card_authorization");
    const signatures = templates.length === 0 ? [] : rows(await admin.from("client_consent_signatures")
      .select("template_id, template_version, response, signed_at")
      .eq("studio_id", studioId).eq("client_id", clientId).in("template_id", templates.map((t) => t.id))
      .order("signed_at", { ascending: false }));
    const latest = new Map<string, { template_version: number; response: string | null }>();
    for (const s of signatures) {
      const id = String(s.template_id);
      if (!latest.has(id)) latest.set(id, { template_version: Number(s.template_version), response: (s.response as string | null) ?? null });
    }
    forms = [];
    for (const t of templates) {
      const state = consentRowState({ form_type: String(t.form_type), version: Number(t.version) }, latest.get(String(t.id)));
      if (consentRowNeedsAttention(state)) {
        forms.push({
          id: String(t.id), title: String(t.title), version: Number(t.version), formType: String(t.form_type), updated: state === "outdated",
        });
      }
    }
    if (forms.length === 0) return { outcome: "nothing_to_sign" };

    intake = one(await admin.from("client_intake_forms").select("id, status")
      .eq("studio_id", studioId).eq("client_id", clientId).is("deleted_at", null)
      .order("created_at", { ascending: false }).limit(1).maybeSingle());
  } catch (e) {
    if (e instanceof ReadFailed) return { outcome: "read_failed" };
    throw e;
  }

  const to = typeof client.email === "string" ? client.email.trim() : "";
  if (!to) return { outcome: "no_email" };

  const openIntakeId = intake && intake.status === "in_progress" && typeof intake.id === "string" ? intake.id : null;
  const slug = typeof studio.slug === "string" ? studio.slug.trim() : "";
  const portalUrl = clientSelfServicePolicyFromStudio(studio).portal && slug
    ? `${deps.appOrigin}/portal/login?studio=${encodeURIComponent(slug)}`
    : null;
  const choice = chooseConsentRequestLink(forms, { intake: openIntakeId !== null, portal: portalUrl !== null });
  if (choice === "no_link" || choice === "not_signable") return { outcome: choice };
  const { link, forms: emailed } = choice;

  if (!(await deps.rateLimit()).allowed) return { outcome: "rate_limited" };

  let appointmentDate: string | null = null;
  try {
    const appt = one(await admin.from("appointments").select("id, starts_at")
      .eq("studio_id", studioId).eq("client_id", clientId).eq("status", "confirmed")
      .gt("starts_at", deps.now().toISOString()).order("starts_at", { ascending: true }).limit(1).maybeSingle());
    appointmentDate = appt ? dateLabel(appt.starts_at, studio.timezone) : null;
  } catch {
    appointmentDate = null;
  }

  const dedupeKey = consentRequestDedupeKey(clientId, emailed);
  const claim = await admin.rpc("claim_client_email_send", {
    p_studio_id: studioId,
    p_template_key: CONSENT_REQUEST_TEMPLATE_KEY,
    p_dedupe_key: dedupeKey,
    p_suppress_key: null,
    p_suppress_seconds: null,
  });
  if (claim.error) return { outcome: "claim_failed" };
  if (claim.data === "duplicate" || claim.data === "suppressed") return { outcome: claim.data };
  if (claim.data !== "claimed") return { outcome: "claim_failed" };

  const email = buildConsentRequestEmail({
    studioName: typeof studio.name === "string" ? studio.name : "",
    forms: emailed.map((f) => ({ title: f.title, updated: f.updated })),
    appointmentDateLabel: appointmentDate,
    actionUrl: link === "intake" && openIntakeId ? deps.intakeUrl(openIntakeId) : (portalUrl as string),
    action: link,
    studioContactEmail: studioClientContactEmail(studio as never),
    reference: emailConsentRequestReference(dedupeKey),
  });

  let sent = false;
  try {
    const result = await deps.send({ to, ...email, studioIdentity: studioEmailIdentity(studio as never) });
    sent = result.ok === true;
  } catch {
    sent = false;
  }
  await admin.rpc("record_client_email_result", {
    p_studio_id: studioId,
    p_template_key: CONSENT_REQUEST_TEMPLATE_KEY,
    p_dedupe_key: dedupeKey,
    p_sent: sent,
  });
  if (!sent) return { outcome: "send_failed" };
  if (link === "intake" && openIntakeId) await deps.stampIntake(openIntakeId).catch(() => undefined);
  return { outcome: "sent", link, formCount: emailed.length, leftOut: forms.length - emailed.length };
}
