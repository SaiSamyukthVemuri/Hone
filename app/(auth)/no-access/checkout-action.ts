"use server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { readGateAccount, type GateSupabase } from "@/lib/subscriptions/gate-account";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { agreedCoupon, sameAgreedPrice, type AgreedPrice } from "@/lib/subscriptions/agreed-price";
import { chargeConsentAnswered, chargeConsentGiven, recordCheckoutConsents } from "@/lib/subscriptions/charge-consent";
import { policyConsentGiven, policyInForce, PolicyVersionNotSaved } from "@/lib/subscriptions/policy-consent";
import {
  createSubscriptionCheckout,
  readAcceptedOffer,
  CHECKOUT_SESSION_TTL_SECONDS,
} from "@/lib/subscriptions/checkout-session";
import {
  parsePlanKey,
  billingRuntimeEnabled,
  checkoutAllowedFor,
} from "@/lib/subscriptions/plans";
import { parseStudioCountry } from "@/lib/billing/signup-country";
import type { PaymentCountry } from "@/lib/billing/payment-jurisdiction";

type Attempt = {
  id: string;
  state: string;
  email: string;
  plan: string;
  country?: string | null;
  intent?: string;
  target?: string | null;
  held?: boolean;
  created: number;
  session: string | null;
  url: string | null;
};

type FoundSession = {
  id: string; status: string | null; url: string | null; expires_at?: number | null; metadata?: Record<string, string> | null; purchaseEnded?: boolean;
} | null;
type SessionStep =
  | { kind: "reuse"; id: string; destination: string }
  | { kind: "wait"; reason: string }
  | { kind: "ended" }
  | { kind: "open" };

function existingSessionStep(session: FoundSession, attempt: Attempt, plan: string, country: string | null | undefined, other: boolean, offer: AgreedPrice | null): SessionStep {
  if (session?.status === "complete") return session.purchaseEnded ? { kind: "ended" } : { kind: "wait", reason: "confirming-payment" };
  if (session?.status !== "open") return { kind: "open" };
  if (other || attempt.plan !== plan || (session.metadata?.hone_plan ?? attempt.plan) !== plan ||
      attempt.country !== country || (session.metadata?.hone_payment_country ?? attempt.country) !== country ||
      (session.metadata?.hone_offer ?? null) !== (offer && agreedCoupon(offer)))
    return { kind: "wait", reason: "checkout-open" };
  if (session.url && (session.expires_at ?? 0) > Date.now() / 1000 + 60) return { kind: "reuse", id: session.id, destination: session.url };
  return { kind: "wait", reason: "checkout-unavailable" };
}

type NamedUser = { email?: string | null; user_metadata?: Record<string, unknown> | null };
const clip = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 100).trim();
function starterOwnerName(user: NamedUser): string {
  const meta = user.user_metadata ?? {};
  const fromMeta = [meta.full_name, meta.name].find((v): v is string => typeof v === "string" && v.trim().length > 0);
  return clip(fromMeta ?? (user.email ?? "").split("@")[0] ?? "") || "Studio owner";
}

type CheckoutMode = {
  admin: () => ReturnType<typeof createAdminClient>;
  claim: (db: ReturnType<typeof createAdminClient>, user: string, plan: string, studio: string, owner: string,
    country: PaymentCountry | null) =>
    PromiseLike<{ data: unknown; error: unknown }>;
  // Constraint: an open Checkout that pays for something else is never shown as this one.
  ours?: (attempt: Attempt) => boolean;
  // Constraint: runs right before the owner is sent to pay, so a refused request never changes a purchase.
  handOver?: (db: ReturnType<typeof createAdminClient>, user: string, attempt: Attempt) => Promise<boolean>;
  studioHasCountry?: boolean;
  // Constraint: only a first purchase may close its own open payment page for another plan or country.
  replacesOpenPage?: boolean;
  at: (reason: string) => string;
  done: string;
  returnPaths?: { success: string; cancel: string };
  starterStudio: (owner: string) => string;
};

export async function beginStudioCheckout(form: FormData) {
  const plan = parsePlanKey(form.get("plan"));
  const country = parseStudioCountry(form.get("country"));
  const chosen = "plan=" + plan + (country ? "&country=" + country : "");
  return runStudioCheckout(form, {
    admin: () => createAdminClient(),
    claim: (db, user, p, studio, owner, country) =>
      db.rpc("claim_hone_signup", { p_user: user, p_plan: p, p_studio: studio, p_owner: owner, p_country: country }),
    at: (reason) => "/no-access?reason=" + reason + (plan && reason.startsWith("checkout-") ? "&" + chosen : ""),
    done: "/dashboard",
    returnPaths: { success: "/no-access?reason=confirming-payment", cancel: "/no-access?" + chosen },
    replacesOpenPage: true,
    starterStudio: (owner) => clip(owner.slice(0, 89) + "'s studio") || "My studio",
  });
}

const REQUEST_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function beginAnotherStudioCheckout(form: FormData) {
  const plan = parsePlanKey(form.get("plan"));
  if (!plan) redirect("/pricing");
  const back = "/signup?plan=" + plan;
  const request = form.get("request");
  if (form.get("confirm_another") !== "yes" || typeof request !== "string" || !REQUEST_TOKEN.test(request))
    redirect(back + "&reason=another-confirm");
  return runStudioCheckout(form, {
    admin: () => createAdminClient(),
    ours: (attempt) => attempt.intent !== "existing",
    handOver: async (db, user, attempt) => {
      if (attempt.intent !== "first") return true;
      const { data, error } = await db.rpc("use_hone_checkout_for_another_studio", { p_attempt: attempt.id, p_user: user, p_request: request });
      return !error && data === true;
    },
    claim: (db, user, p, studio, owner, country) =>
      db.rpc("claim_hone_another_studio", {
        p_user: user, p_plan: p, p_request: request, p_studio: studio, p_owner: owner, p_country: country,
      }),
    at: (reason) => back + "&reason=" + reason,
    done: back + "&reason=confirming-payment",
    returnPaths: { success: back + "&reason=confirming-payment", cancel: back },
    starterStudio: (owner) => clip(owner.slice(0, 85) + "'s new studio") || "New studio",
  });
}

const PLAN_REFUSALS: Record<string, string> = {
  already_paid: "already-paid", seat_limit: "team-too-big", studio_currency: "studio-currency", other_owner_paying: "other-owner",
};

export async function beginStudioPlanCheckout(studioId: string, form: FormData) {
  const plan = parsePlanKey(form.get("plan"));
  const request = form.get("request");
  const back = "/settings/subscription";
  if (typeof request !== "string" || !REQUEST_TOKEN.test(request) || !REQUEST_TOKEN.test(studioId)) redirect(back + "?reason=checkout-unavailable");
  return runStudioCheckout(form, {
    admin: () => createAdminClient(),
    claim: (db, user, p, _studio, owner, country) =>
      db.rpc("claim_hone_studio_plan", { p_user: user, p_studio: studioId, p_plan: p, p_request: request, p_owner: owner, p_country: country }),
    ours: (attempt) => attempt.target === studioId.toLowerCase(),
    studioHasCountry: true,
    at: (reason) => back + "?reason=" + reason + (plan ? "&plan=" + plan : ""),
    done: back + "?reason=confirming-payment",
    returnPaths: { success: back + "?reason=confirming-payment", cancel: back + (plan ? "?plan=" + plan : "") },
    starterStudio: () => "Studio",
  });
}

// Constraint: Stripe's own answer after the closing decides. Only "expired" frees the purchase.
async function closeOpenPage(client: ReturnType<typeof createBillingStripeClient>, attempt: Attempt & { session: string }): Promise<"closed" | "paid" | "unknown"> {
  await client.closeCheckout(attempt.session).catch(() => undefined);
  const now: FoundSession = await client.findAttemptSession(attempt).catch(() => null);
  if (now?.id !== attempt.session) return "unknown";
  return now.status === "expired" ? "closed" : now.status === "complete" ? "paid" : "unknown";
}

async function runStudioCheckout(form: FormData, mode: CheckoutMode): Promise<never> {
  if (!billingRuntimeEnabled(process.env)) redirect("/no-access");
  const plan = parsePlanKey(form.get("plan"));
  if (!plan) redirect(mode.at("checkout-input"));
  if (!chargeConsentAnswered(form.get("charge_consent"), plan)) redirect(mode.at("checkout-charge"));
  if (!policyConsentGiven(form.get("consent"))) redirect(mode.at("checkout-consent"));
  const answered = parseStudioCountry(form.get("country"));
  if (!answered && !mode.studioHasCountry) redirect(mode.at("checkout-country"));
  const auth = await createClient();
  const {
    data: { user },
  } = await auth.auth.getUser();
  if (!user?.email_confirmed_at || !user.email) redirect("/login");
  // Security: the verified session email must be admitted before any signup claim.
  if (!checkoutAllowedFor(process.env, user.email)) redirect("/no-access");
  if (!policyInForce(process.env)) redirect(mode.at("checkout-terms"));
  const owner = starterOwnerName(user);
  const studio = mode.starterStudio(owner);
  const gateAccount = await readGateAccount(auth as unknown as GateSupabase, user.id);
  if (gateAccount.receptionist && gateAccount.receptionistKind !== "invitation") redirect("/no-access");

  let destination = mode.at("checkout-unavailable");
  let replaced = false;
  let claimedGeneration: number | null = null;
  let claimedAttempt: string | null = null;
  let admin: ReturnType<typeof createAdminClient> | null = null;
  async function releaseLease() {
    if (!admin || claimedGeneration === null || claimedAttempt === null) return;
    const generation = claimedGeneration;
    claimedGeneration = null;
    await Promise.resolve(admin.rpc("release_hone_checkout_generation", { p_attempt: claimedAttempt, p_user: user!.id, p_generation: generation })).catch(() => undefined);
  }
  try {
    const client = createBillingStripeClient(process.env);
    admin = mode.admin();
    const { data, error } = await mode.claim(admin, user.id, plan, studio, owner, answered);
    if (error || !data) throw new Error("claim_failed");
    const a = data as Attempt;
    if (a.state === "country_required") {
      destination = mode.at("checkout-country");
      throw new Error("country_required");
    }
    if (a.state === "ineligible") {
      destination = mode.at("another-ineligible");
      throw new Error("ineligible");
    }
    if (Object.hasOwn(PLAN_REFUSALS, a.state)) {
      destination = mode.at(PLAN_REFUSALS[a.state]);
      throw new Error(a.state);
    }
    const db = admin;
    const other = mode.ours ? !mode.ours(a) : false;
    const country = answered ?? a.country;
    const ownPurchase = a.state === "open" && a.plan === plan && a.country === country && !other && !a.held;
    const offer = ownPurchase && a.target ? await readAcceptedOffer(db, a.id) : null;
    if (ownPurchase && !chargeConsentGiven(form.get("charge_consent"), plan, offer)) {
      destination = mode.at("checkout-price");
      throw new Error("other_price");
    }
    if (ownPurchase) await recordCheckoutConsents(db, { attempt: a.id, user: user.id, plan, offer });
    // Constraint: an offer accepted in another tab meanwhile closes this Checkout, so nobody pays the older price.
    const payAt = async (session: string, url: string) => {
      if (a.target && !sameAgreedPrice(offer, await readAcceptedOffer(db, a.id))) {
        await client.closeCheckout(session);
        await db.rpc("expire_hone_checkout", { p_attempt: a.id, p_user: user.id, p_session: session, p_generation: null });
        return mode.at("checkout-price");
      }
      return !mode.handOver || (await mode.handOver(db, user.id, a)) ? url : mode.at("checkout-unavailable");
    };
    const claimLease = async () => {
      const claimed = await db.rpc("claim_hone_checkout_generation", { p_attempt: a.id, p_user: user.id });
      if (claimed.error) throw new Error("generation_failed");
      const generation = typeof claimed.data === "number" ? claimed.data : null;
      if (generation !== null) {
        claimedGeneration = generation;
        claimedAttempt = a.id;
      }
      return generation;
    };
    if (a.state === "expired") {
      destination = mode.at("checkout-expired");
    } else if (a.state !== "open" || a.held) {
      destination = mode.done;
    } else if (a.session || a.created + CHECKOUT_SESSION_TTL_SECONDS <= Date.now() / 1000) {
      const generation = a.session ? null : await claimLease();
      if (!a.session && generation === null) {
        destination = mode.at("confirming-payment");
      } else {
        const previous = await client.findAttemptSession(a);
        const step = existingSessionStep(previous, a, plan, country, other, offer);
        if (step.kind === "wait" && step.reason === "checkout-open" && mode.replacesOpenPage && a.session && previous?.id === a.session) {
          const page = await closeOpenPage(client, { ...a, session: a.session });
          if (page === "closed") {
            const freed = await db.rpc("expire_hone_checkout", { p_attempt: a.id, p_user: user.id, p_session: a.session, p_generation: null });
            if (freed.error) throw new Error("release_failed");
            replaced = true;
          }
          destination = mode.at(page === "paid" ? "confirming-payment" : "checkout-close");
        } else if (step.kind === "wait" || step.kind === "reuse") {
          await releaseLease();
          destination = step.kind === "wait" ? mode.at(step.reason) : await payAt(step.id, step.destination);
        } else {
          const release = await db.rpc("expire_hone_checkout", {
            p_attempt: a.id,
            p_user: user.id,
            p_session: previous?.id ?? null,
            p_generation: generation,
          });
          if (release.error) throw new Error("release_failed");
          if (release.data === false) await releaseLease();
          else claimedGeneration = null;
          destination = mode.at(release.data === false && step.kind === "open" ? "confirming-payment" : "checkout-expired");
        }
      }
    } else if (other || a.plan !== plan || a.country !== country) {
      destination = mode.at("checkout-open");
    } else {
      let step = existingSessionStep(await client.findAttemptSession(a), a, plan, country, other, offer);
      let generation: number | null = null;
      if (step.kind === "open") {
        generation = await claimLease();
        if (generation !== null && generation > 1) {
          step = existingSessionStep(await client.findAttemptSession(a), a, plan, country, other, offer);
          if (step.kind !== "open") await releaseLease();
        }
      }
      if (step.kind === "wait" || step.kind === "ended") {
        destination = mode.at(step.kind === "wait" ? step.reason : "confirming-payment");
      } else {
        const requestSeconds = Math.floor(Date.now() / 1000);
        const result = step.kind === "reuse"
          ? { ok: true as const, sessionId: step.id, url: step.destination }
          : generation === null
            ? { ok: false as const, reason: "in_flight" }
            : await createSubscriptionCheckout({
                client,
                plan,
                env: process.env,
                origin: getRequiredAppOrigin(),
                user: { id: user.id, email: a.email },
                attemptId: a.id,
                country: parseStudioCountry(a.country ?? null) ?? undefined,
                generation,
                nowSeconds: requestSeconds,
                offer,
                studio: a.target,
                ...(mode.returnPaths ? { returnPaths: mode.returnPaths } : {}),
              });
        if (!result.ok && generation === null) destination = mode.at("confirming-payment");
        if (!result.ok && generation !== null) await releaseLease();
        if (result.ok) {
          const bound = await db.rpc("bind_hone_checkout", {
            p_attempt: a.id,
            p_user: user.id,
            p_session: result.sessionId,
            p_url: result.url,
          });
          if (bound.error) throw new Error("bind_failed");
          destination = bound.data
            ? await payAt(result.sessionId, result.url)
            : mode.at("confirming-payment");
        }
      }
    }
  } catch (error) {
    if (error instanceof PolicyVersionNotSaved) destination = mode.at("checkout-terms");
    await releaseLease();
  }
  // Constraint: once only. The second run claims anew, with its own consent, and closes nothing.
  if (replaced) return runStudioCheckout(form, { ...mode, replacesOpenPage: false });
  redirect(destination);
}
