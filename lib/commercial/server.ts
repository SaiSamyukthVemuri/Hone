import "server-only";
import { isAdmin } from "@/lib/admin";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { deliverStudioMessage, studioMailDeps, studioInvitationPayload, type InvitationMailResult } from "@/lib/email/send-studio-invitation";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { isBillingLive } from "@/lib/subscriptions/billing-mode";
import { agreedPricesReady } from "@/lib/subscriptions/checkout-session";
import { acceptanceListActive, billingRuntimeEnabled, checkoutAllowedFor, parsePlanKey, type PlanKey } from "@/lib/subscriptions/plans";
import { ENDING_COLUMNS, endingFromRow, endingState, type AccessEnding, type EndingState } from "./access-ending";
import { AGREEMENT_COLUMNS, agreementFromRow, MESSAGE_COLUMNS, messageFromRow, studioClass, type Agreement, type Canceled, type StudioClass, type StudioMessage } from "./agreement";
import { isPaid, readForm, type Offer, type StudioForm } from "./offer";
import type { Statement } from "./statement";

export type Admin = ReturnType<typeof createAdminClient>;
export type Operator = { admin: Admin; id: string; email: string };

export async function commercialOperator(action: string, targetId: string | null, targetType = "studio"): Promise<Operator> {
  const { data: { user } } = await (await createClient()).auth.getUser();
  if (!user?.email || !isAdmin(user)) {
    await logAdminAction({ actorUserId: user?.id ?? null, actorEmail: user?.email ?? null, action, targetType, targetId, outcome: "blocked" });
    throw new Error("Not authorized.");
  }
  return { admin: createAdminClient(), id: user.id, email: user.email };
}

export type CommandAnswer = Record<string, unknown> & { status: string };

export async function runCommand(operator: Operator, fn: string, args: Record<string, unknown>, target: { action: string; id: string; type?: string }): Promise<CommandAnswer> {
  const { data, error } = await operator.admin.rpc(fn, { ...args, p_actor: operator.id, p_actor_email: operator.email });
  const answer = typeof data === "string" ? { status: data } : (data as CommandAnswer | null);
  if (!error && answer && typeof answer.status === "string") return answer;
  console.error(JSON.stringify({ event: "commercial_command_failed", command: fn, code: dbErrorCode(error), timestamp: new Date().toISOString() }));
  await logAdminAction({ actorUserId: operator.id, actorEmail: operator.email, action: target.action, targetType: target.type ?? "studio", targetId: target.id, outcome: "failed", metadata: { reason: "command_failed" } });
  return { status: (error?.message ?? "").includes("free_through_past") ? "free_through_past" : "failed" };
}

// Constraint: an offer names the page for choosing a plan only while it is open to every owner.
export function ownersChoosePlans(): boolean {
  return checkoutAllowedFor(process.env, null);
}

// Constraint: true only once the checkout reads hone_accepted_offer. Before that it would charge the full price.
export const CHECKOUT_KNOWS_OFFERS = true;
export type Payable = { standard: boolean; dollar: boolean };
async function dollarReady(): Promise<boolean> {
  try {
    return CHECKOUT_KNOWS_OFFERS && (!isBillingLive(process.env) || (await agreedPricesReady(createBillingStripeClient(process.env), true)));
  } catch {
    return false;
  }
}
const payable = async (open: boolean): Promise<Payable> => ({ standard: open, dollar: open && (await dollarReady()) });
export const paidOffersOpen = (): Promise<Payable> => payable(billingRuntimeEnabled(process.env) && (ownersChoosePlans() || acceptanceListActive(process.env)));

// Constraint: a price is offered only to an owner who can really pay it.
export async function cannotPay({ arrangement }: Pick<Offer, "arrangement">, email: string): Promise<boolean> {
  if (!isPaid(arrangement)) return false;
  const open = billingRuntimeEnabled(process.env) && checkoutAllowedFor(process.env, email);
  return !(open && (arrangement !== "one_dollar" || (await dollarReady())));
}

export function invitationMessage(input: { studioId: string; studioName: string; ownerFirstName: string; ownerEmail: string; statement: Statement }) {
  const { ownerEmail, ...rest } = input;
  return studioInvitationPayload({ ...rest, to: ownerEmail, origin: getRequiredAppOrigin() });
}

export type EndingTarget = { studioName: string; timezone: string; ownerEmail: string };

// Constraint: the notice goes to the address an active owner signs in with, never to a contact address.
export async function endingTarget(admin: Admin, studioId: string): Promise<EndingTarget | null> {
  const [studio, owners] = await Promise.all([
    admin.from("studios").select("name, timezone, owner_email").eq("id", studioId).maybeSingle(),
    admin.from("practitioners").select("user_id, email").eq("studio_id", studioId).eq("role", "owner").eq("active", true).not("user_id", "is", null).order("created_at"),
  ]);
  const s = mustRead(studio) as { name: string; timezone: string; owner_email: string } | null;
  const rows = (mustRead(owners) ?? []) as { user_id: string; email: string | null }[];
  const owner = rows.find((row) => row.email?.toLowerCase() === s?.owner_email.toLowerCase()) ?? rows[0];
  if (!s || !owner) return null;
  const { data, error } = await admin.auth.admin.getUserById(owner.user_id);
  if (error) throw new Error("db_error:auth");
  return data.user?.email && data.user.email_confirmed_at ? { studioName: s.name, timezone: s.timezone, ownerEmail: data.user.email } : null;
}

export async function sendQueued(admin: Admin, messageId: unknown): Promise<InvitationMailResult | null> {
  return typeof messageId === "string" ? deliverStudioMessage(messageId, studioMailDeps(admin, getRequiredAppOrigin())) : null;
}

function mustRead<T>(result: { data: T; error: unknown }): T {
  if (result.error) throw new Error(`db_error:${dbErrorCode(result.error)}`);
  return result.data;
}

export type Draft = { id: string; revision: number; form: StudioForm; updatedAt: string; createdByEmail: string };
type DraftRow = { id: string; revision: number; form: unknown; updated_at: string; created_by_email: string };
const draftFromRow = (row: DraftRow): Draft => ({ id: row.id, revision: row.revision, form: readForm(row.form), updatedAt: row.updated_at, createdByEmail: row.created_by_email });
const DRAFT_COLUMNS = "id, revision, form, updated_at, created_by_email";

export async function loadDraft(id: string): Promise<{ status: "open"; draft: Draft } | { status: "created"; studioId: string } | { status: "missing" }> {
  await requirePlatformAdmin();
  const row = mustRead(await createAdminClient().from("hone_studio_drafts").select(DRAFT_COLUMNS + ", status, studio_id").eq("id", id).maybeSingle()) as (DraftRow & { status: string; studio_id: string | null }) | null;
  if (row?.status === "created" && row.studio_id) return { status: "created", studioId: row.studio_id };
  return row?.status === "open" ? { status: "open", draft: draftFromRow(row) } : { status: "missing" };
}

export type StudioAccount = { firstName: string; lastName: string; phone: string | null; country: string; region: string; expectedGoLive: string | null; source: string | null; notes: string | null };
export type StudioCommercial = {
  paidPlan: PlanKey | null;
  canceled: Canceled;
  inForce: Agreement | null;
  open: Agreement | null;
  waiting: Agreement | null;
  history: Agreement[];
  unreadable: Pick<Agreement, "id" | "version" | "state" | "createdAt" | "createdByEmail">[];
  messages: StudioMessage[];
  account: StudioAccount | null;
  invitedUntil: string | null;
  ending: (AccessEnding & { message: StudioMessage; state: EndingState }) | null;
};

type SubscriptionRow = { studio_id: string; plan: string; canceled_at: string | null };
function subscriptionOf(row: SubscriptionRow | undefined): Pick<StudioCommercial, "paidPlan" | "canceled"> {
  const plan = parsePlanKey(row?.plan);
  return row?.canceled_at && plan ? { paidPlan: null, canceled: { plan, at: row.canceled_at } } : { paidPlan: plan, canceled: null };
}

// Constraint: internal, grandfathered and agreed free time are never offered an end.
export function canEndAccess(c: StudioCommercial | null): boolean {
  return Boolean(c && !c.paidPlan && !c.canceled && !c.open && !c.waiting && !c.ending && (!c.inForce || c.inForce.arrangement === "complimentary"));
}

const unanswered = (row: Agreement) => row.state === "draft" || row.state === "sent";
// Constraint: with an active owner, an unanswered offer changes nothing yet and is not an invitation.
async function ownersOf(admin: Admin, studioIds: string[]): Promise<Set<string>> {
  if (studioIds.length === 0) return new Set();
  const rows = mustRead(await admin.from("practitioners").select("studio_id").in("studio_id", studioIds).eq("role", "owner").eq("active", true)) as { studio_id: string }[] | null;
  return new Set((rows ?? []).map((row) => row.studio_id));
}

const ENDING_READ = `${ENDING_COLUMNS}, hone_studio_messages(${MESSAGE_COLUMNS})`;
function readEnding(row: Record<string, unknown> | null) {
  if (!row) return null;
  const ending = endingFromRow(row);
  const message = messageFromRow(row.hone_studio_messages as Record<string, unknown>);
  return { ...ending, message, state: endingState(ending, message, Date.now()) };
}

export async function loadStudioCommercial(studioId: string): Promise<StudioCommercial | null> {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  try {
    const [subscriptions, agreements, messages, account, invitation, ending, owners] = await Promise.all([
      admin.rpc("hone_studio_subscriptions", { p_studio: studioId }),
      admin.from("hone_studio_agreements").select(AGREEMENT_COLUMNS).eq("studio_id", studioId).order("version", { ascending: false }),
      admin.from("hone_studio_messages").select(MESSAGE_COLUMNS).eq("studio_id", studioId).eq("kind", "invitation").order("created_at", { ascending: false }).order("id", { ascending: false }).limit(20),
      admin.from("hone_studio_accounts").select("owner_first_name, owner_last_name, owner_phone, business_country, region, expected_go_live, acquisition_source, internal_notes").eq("studio_id", studioId).maybeSingle(),
      admin.from("pending_invitations").select("expires_at").eq("studio_id", studioId).eq("role", "owner").eq("status", "pending").gt("expires_at", new Date().toISOString()).limit(1).maybeSingle(),
      admin.from("hone_access_endings").select(ENDING_READ).eq("studio_id", studioId).is("withdrawn_at", null).maybeSingle(),
      ownersOf(admin, [studioId]),
    ]);
    const history: Agreement[] = [], unreadable: StudioCommercial["unreadable"] = [];
    for (const row of (mustRead(agreements) ?? []) as unknown as Record<string, unknown>[]) {
      const agreement = agreementFromRow(row);
      if (agreement) history.push(agreement);
      else if (row.state === "superseded" || row.state === "ended") unreadable.push({ id: String(row.id), version: Number(row.version), state: row.state, createdAt: String(row.created_at), createdByEmail: String(row.created_by_email) });
      else throw new Error("unreadable_agreement");
    }
    const a = mustRead(account) as Record<string, string | null> | null;
    return {
      ...subscriptionOf(((mustRead(subscriptions) ?? []) as SubscriptionRow[])[0]),
      history,
      unreadable,
      inForce: history.find((row) => row.state === "accepted") ?? null,
      open: owners.has(studioId) ? null : history.find(unanswered) ?? null,
      waiting: owners.has(studioId) ? history.find(unanswered) ?? null : null,
      messages: ((mustRead(messages) ?? []) as unknown as Record<string, unknown>[]).map(messageFromRow),
      account: a && {
        firstName: a.owner_first_name ?? "", lastName: a.owner_last_name ?? "", phone: a.owner_phone, country: a.business_country ?? "", region: a.region ?? "",
        expectedGoLive: a.expected_go_live, source: a.acquisition_source, notes: a.internal_notes,
      },
      invitedUntil: (mustRead(invitation) as { expires_at: string } | null)?.expires_at ?? null,
      ending: readEnding(mustRead(ending) as Record<string, unknown> | null),
    };
  } catch (error) {
    console.error(JSON.stringify({ event: "studio_commercial_read_failed", reason: error instanceof Error ? error.message.slice(0, 80) : "unknown", timestamp: new Date().toISOString() }));
    return null;
  }
}

export type OnboardingRow = { id: string; studioId: string; name: string; ownerEmail: string; accepted: boolean; agreement: Agreement | null; message: StudioMessage | null; invitedUntil: string | null };
export type OnboardingBoard = { drafts: Draft[]; waiting: OnboardingRow[]; accepted: OnboardingRow[]; total: number };
export const BOARD_LIMIT = 100;

// Constraint: a failed read throws, so it never looks empty. One unreadable agreement shows as unreadable.
export async function loadOnboardingBoard(): Promise<OnboardingBoard> {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const [drafts, agreements] = await Promise.all([
    admin.from("hone_studio_drafts").select(DRAFT_COLUMNS).eq("status", "open").order("updated_at", { ascending: false }).limit(BOARD_LIMIT),
    admin.from("hone_studio_agreements").select(AGREEMENT_COLUMNS + ", studios(name, owner_email)", { count: "exact" }).in("state", ["draft", "sent", "accepted"]).order("created_at", { ascending: false }).limit(BOARD_LIMIT),
  ]);
  const rows = (mustRead(agreements) ?? []) as unknown as (Record<string, unknown> & { studio_id: string; studios: { name: string; owner_email: string } | null })[];
  const ids = [...new Set(rows.map((row) => row.studio_id))];
  const waitingFor = rows.filter((row) => row.state !== "accepted").map((row) => row.studio_id);
  const [messages, invitations, owners] = ids.length === 0 ? [[], [], new Set<string>()] : await Promise.all([
    admin.from("hone_studio_messages").select(MESSAGE_COLUMNS).in("studio_id", ids).eq("kind", "invitation").order("created_at", { ascending: false }).then(mustRead),
    admin.from("pending_invitations").select("studio_id, expires_at").in("studio_id", ids).eq("role", "owner").eq("status", "pending").gt("expires_at", new Date().toISOString()).then(mustRead),
    ownersOf(admin, waitingFor),
  ]);
  const newest = new Map<string, StudioMessage>();
  for (const row of (messages ?? []) as unknown as Record<string, unknown>[]) if (!newest.has(String(row.studio_id))) newest.set(String(row.studio_id), messageFromRow(row));
  const until = new Map(((invitations ?? []) as { studio_id: string; expires_at: string }[]).map((row) => [row.studio_id, row.expires_at]));
  const list = rows.map((row): OnboardingRow => ({
    id: String(row.id), studioId: row.studio_id, name: row.studios?.name ?? "", ownerEmail: row.studios?.owner_email ?? "", accepted: row.state === "accepted",
    agreement: agreementFromRow(row), message: newest.get(row.studio_id) ?? null, invitedUntil: until.get(row.studio_id) ?? null,
  }));
  return {
    drafts: ((mustRead(drafts) ?? []) as unknown as DraftRow[]).map(draftFromRow),
    waiting: list.filter((row) => !row.accepted && !owners.has(row.studioId)),
    accepted: list.filter((row) => row.accepted),
    total: agreements.count ?? list.length,
  };
}

export async function loadUnsentEndings(admin: Admin): Promise<string[]> {
  const rows = mustRead(await admin.from("hone_access_endings").select(ENDING_READ).is("withdrawn_at", null)) as unknown as Record<string, unknown>[] | null;
  return (rows ?? []).filter((row) => ["not_sent", "too_late"].includes(readEnding(row)?.state ?? "")).map((row) => String(row.studio_id));
}

export async function loadStudioClasses(): Promise<((studioId: string) => StudioClass) | null> {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  try {
    const [subscriptions, agreements, endings] = await Promise.all([
      admin.rpc("hone_studio_subscriptions", { p_studio: null }).then(mustRead),
      admin.from("hone_studio_agreements").select(AGREEMENT_COLUMNS).in("state", ["draft", "sent", "accepted"]).then(mustRead),
      admin.from("hone_access_endings").select(ENDING_READ).is("withdrawn_at", null).then(mustRead),
    ]);
    const ending = new Map(((endings ?? []) as unknown as Record<string, unknown>[]).map((row) => [String(row.studio_id), readEnding(row)]));
    const subscription = new Map(((subscriptions ?? []) as SubscriptionRow[]).map((row) => [row.studio_id, row]));
    const asked = (agreements ?? []) as unknown as { studio_id: string; state: string }[];
    const owners = await ownersOf(admin, asked.filter((row) => row.state !== "accepted").map((row) => row.studio_id));
    const byStudio = Map.groupBy((agreements ?? []) as unknown as (Record<string, unknown> & { studio_id: string })[], (row) => row.studio_id);
    return (studioId) => {
      const rows = (byStudio.get(studioId) ?? []).map(agreementFromRow);
      if (rows.includes(null)) return studioClass(null);
      const known = rows as Agreement[];
      return studioClass({ ...subscriptionOf(subscription.get(studioId)), inForce: known.find((row) => row.state === "accepted") ?? null, open: owners.has(studioId) ? null : known.find((row) => row.state !== "accepted") ?? null, ending: ending.get(studioId) });
    };
  } catch (error) {
    console.error(JSON.stringify({ event: "studio_classes_read_failed", reason: error instanceof Error ? error.message.slice(0, 80) : "unknown", timestamp: new Date().toISOString() }));
    return null;
  }
}
