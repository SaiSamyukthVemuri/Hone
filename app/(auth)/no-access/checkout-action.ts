"use server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { readGateAccount, type GateSupabase } from "@/lib/subscriptions/gate-account";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { policyConsentGiven } from "@/lib/subscriptions/policy-consent";
import {
  createSubscriptionCheckout,
  CHECKOUT_SESSION_TTL_SECONDS,
} from "@/lib/subscriptions/checkout-session";
import {
  parsePlanKey,
  isSelfServeCheckoutEnabled,
} from "@/lib/subscriptions/plans";

type Attempt = {
  id: string;
  /** 0430: claim_hone_another_studio answers {state:'ineligible'} for an account that may not buy another studio. */
  state: string;
  email: string;
  plan: string;
  created: number;
  session: string | null;
  url: string | null;
};

type FoundSession = { id: string; status: string | null; url: string | null; expires_at?: number | null; metadata?: Record<string, string> | null } | null;
type SessionStep =
  | { kind: "reuse"; id: string; destination: string }
  | { kind: "wait"; reason: string }
  | { kind: "open" };

// What the attempt's existing Stripe session allows. One payment path per attempt: a finished payment is confirmed; a session still
// open is the ONLY way to pay, handed over only for the tier the owner asked for and with over a minute left (otherwise waited on,
// since it can still be paid); only an expired session, or none, lets a new one be opened or the attempt be expired.
function existingSessionStep(session: FoundSession, attempt: Attempt, plan: string): SessionStep {
  if (session?.status === "complete") return { kind: "wait", reason: "confirming-payment" };
  if (session?.status !== "open") return { kind: "open" };
  // The session was opened for the attempt's tier. Another tier is never handed it: that would buy, and provision, a plan the
  // owner did not pick.
  if (attempt.plan !== plan || (session.metadata?.hone_plan ?? attempt.plan) !== plan)
    return { kind: "wait", reason: "checkout-open" };
  if (session.url && (session.expires_at ?? 0) > Date.now() / 1000 + 60) return { kind: "reuse", id: session.id, destination: session.url };
  // Under a minute left is too short to hand over, but it can still be paid. Opening another beside it would leave two payable
  // sessions, so wait: once Stripe reports it expired, the owner's retry opens a fresh one.
  return { kind: "wait", reason: "checkout-unavailable" };
}

type NamedUser = { email?: string | null; user_metadata?: Record<string, unknown> | null };
const clip = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 100).trim();
function starterOwnerName(user: NamedUser): string {
  const meta = user.user_metadata ?? {};
  const fromMeta = [meta.full_name, meta.name].find((v): v is string => typeof v === "string" && v.trim().length > 0);
  return clip(fromMeta ?? (user.email ?? "").split("@")[0] ?? "") || "Studio owner";
}

// The two purchases a signed-in account can start. "first": the account's own first studio, from the no-access page.
// "another" (Sam, 6 Dec, #1878): an existing owner's explicitly confirmed additional studio, from the signup choice, keyed by
// the request token minted when that choice was shown, so a double submit, a retry or a return never buys a second one.
// Everything after the claim (one session per attempt, the generation lease, binding) is shared.
type CheckoutMode = {
  /** The service-role client, made lazily inside the request's error handling (each entry names its own use of it). */
  admin: () => ReturnType<typeof createAdminClient>;
  claim: (db: ReturnType<typeof createAdminClient>, user: string, plan: string, studio: string, owner: string) =>
    PromiseLike<{ data: unknown; error: unknown }>;
  /** Where a reason (checkout-open, confirming-payment, ...) is shown for this purchase. */
  at: (reason: string) => string;
  /** Where an attempt that is no longer open (paid) sends the owner. */
  done: string;
  returnPaths?: { success: string; cancel: string };
  starterStudio: (owner: string) => string;
};

export async function beginStudioCheckout(form: FormData) {
  const plan = parsePlanKey(form.get("plan"));
  return runStudioCheckout(form, {
    admin: () => createAdminClient(),
    claim: (db, user, p, studio, owner) => db.rpc("claim_hone_signup", { p_user: user, p_plan: p, p_studio: studio, p_owner: owner }),
    at: (reason) => "/no-access?reason=" + reason + (plan && reason.startsWith("checkout-") ? "&plan=" + plan : ""),
    done: "/dashboard",
    starterStudio: (owner) => clip(owner.slice(0, 89) + "'s studio") || "My studio",
  });
}

const REQUEST_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Sam (6 Dec, #1878): "create another studio" is intentional only. It needs the explicit confirmation and the request token
// from the choice (app/signup/ExistingStudioChoice.tsx); without either, nothing is claimed and Stripe is never called.
export async function beginAnotherStudioCheckout(form: FormData) {
  const plan = parsePlanKey(form.get("plan"));
  if (!plan) redirect("/pricing");
  const back = "/signup?plan=" + plan;
  const request = form.get("request");
  if (form.get("confirm_another") !== "yes" || typeof request !== "string" || !REQUEST_TOKEN.test(request))
    redirect(back + "&reason=another-confirm");
  return runStudioCheckout(form, {
    admin: () => createAdminClient(),
    claim: (db, user, p, studio, owner) =>
      db.rpc("claim_hone_another_studio", { p_user: user, p_plan: p, p_request: request, p_studio: studio, p_owner: owner }),
    at: (reason) => back + "&reason=" + reason,
    done: back + "&reason=confirming-payment",
    returnPaths: { success: back + "&reason=confirming-payment", cancel: back },
    starterStudio: (owner) => clip(owner.slice(0, 85) + "'s new studio") || "New studio",
  });
}

async function runStudioCheckout(form: FormData, mode: CheckoutMode) {
  if (!isSelfServeCheckoutEnabled(process.env)) redirect("/no-access");
  const plan = parsePlanKey(form.get("plan"));
  if (!plan) redirect(mode.at("checkout-input"));
  // Codex P2 4817689370: the owner accepts the current policies before anything is claimed or Stripe is called. The purchase
  // command records the server's current versions on the open purchase (0430); none comes from the browser.
  if (!policyConsentGiven(form.get("consent"))) redirect(mode.at("checkout-consent"));
  const auth = await createClient();
  const {
    data: { user },
  } = await auth.auth.getUser();
  if (!user?.email_confirmed_at || !user.email) redirect("/login");
  // Sam (6 Dec): the studio details come AFTER Checkout, in the onboarding welcome step. Until then the attempt carries
  // the account's own name and a starter studio name, both editable there (saveStudioDetailsAction).
  const owner = starterOwnerName(user);
  const studio = mode.starterStudio(owner);
  // HON-70 (Sam, 6 Dec 2026): a receptionist, in any state, is NEVER sent into owner signup or payment. Checked before any attempt is
  // claimed or any Stripe call is made, so a direct submit cannot get past the page's own rule (tests/lib/subscriptions/checkout-action.test.ts).
  if ((await readGateAccount(auth as unknown as GateSupabase, user.id)).receptionist) redirect("/no-access");

  let destination = mode.at("checkout-unavailable");
  // The generation this request claimed, while it holds the two-minute lease and no session is bound.
  let claimedGeneration: number | null = null;
  let claimedAttempt: string | null = null;
  let admin: ReturnType<typeof createAdminClient> | null = null;
  async function releaseLease() {
    if (!admin || claimedGeneration === null || claimedAttempt === null) return;
    const generation = claimedGeneration;
    claimedGeneration = null;
    // Ignored on failure: the lease then lapses by itself after two minutes, exactly as before.
    await Promise.resolve(admin.rpc("release_hone_checkout_generation", { p_attempt: claimedAttempt, p_user: user!.id, p_generation: generation })).catch(() => undefined);
  }
  try {
    const client = createBillingStripeClient(process.env);
    admin = mode.admin();
    const { data, error } = await mode.claim(admin, user.id, plan, studio, owner);
    if (error || !data) throw new Error("claim_failed");
    const a = data as Attempt;
    if (a.state === "ineligible") {
      destination = mode.at("another-ineligible");
      throw new Error("ineligible");
    }
    const db = admin;
    // Claims this attempt's checkout generation and its two-minute lease, or null while another request holds it.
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
    if (a.state !== "open") {
      destination = mode.done;
    } else if (a.created + CHECKOUT_SESSION_TTL_SECONDS <= Date.now() / 1000) {
      // Past the attempt's 31 minutes no new session is opened for it; the only question is whether one it already has can still
      // be paid. For an UNBOUND attempt that is decided by a lookup made while holding the lease: a request that created a session
      // and lost Stripe's response hands its lease back only after its create ended, so an earlier empty answer proves nothing,
      // and expiring on it would leave that session payable beside the owner's next attempt.
      const generation = a.session ? null : await claimLease();
      if (!a.session && generation === null) {
        destination = mode.at("confirming-payment");
      } else {
        const previous = await client.findAttemptSession(a);
        const step = existingSessionStep(previous, a, plan);
        if (step.kind !== "open") {
          await releaseLease();
          destination = step.kind === "wait" ? mode.at(step.reason) : step.destination;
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
          // Refused: another request holds a live generation lease and is creating this attempt's session. Wait on it.
          destination = mode.at(release.data === false ? "confirming-payment" : "checkout-expired");
        }
      }
    } else if (a.plan !== plan) {
      destination = mode.at("checkout-open");
    } else if (a.url) {
      destination = a.url;
    } else {
      // A crash can leave a session at Stripe that was never bound. Reuse it rather than open a second one.
      // A failed lookup leaves that session's state unknown, so it fails closed (checkout-unavailable) rather than open another.
      let step = existingSessionStep(await client.findAttemptSession(a), a, plan);
      // The generation that keys the Stripe request is claimed in the database FIRST, atomically: a second
      // overlapping submission gets none and waits on the first (confirming) instead of creating another session.
      let generation: number | null = null;
      if (step.kind === "open") {
        generation = await claimLease();
        // The lookup above was made before this request held the lease. A request that held an earlier generation may since have
        // created a session, lost Stripe's response and handed the lease back, so look again now that no other request can create
        // one. Generation 1 is the attempt's first claim: no earlier request held a generation, so no session can carry it yet.
        if (generation !== null && generation > 1) {
          step = existingSessionStep(await client.findAttemptSession(a), a, plan);
          if (step.kind !== "open") await releaseLease();
        }
      }
      if (step.kind === "wait") {
        destination = mode.at(step.reason);
      } else {
        // Expiry is measured from THIS request, never from the claim: Stripe refuses a session that
        // expires in under 30 minutes, and a retry a minute after the claim would otherwise fall below it.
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
                generation,
                nowSeconds: requestSeconds,
                ...(mode.returnPaths ? { returnPaths: mode.returnPaths } : {}),
              });
        if (!result.ok && generation === null) destination = mode.at("confirming-payment");
        // Price retrieval or session creation failed AFTER this request took the lease: give it back so the owner's retry is not
        // told to wait on a request that has already ended. A session Stripe may have created is found by the retry's lookup,
        // which it makes while holding the lease.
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
            ? result.url
            : mode.at("confirming-payment");
        }
      }
    }
  } catch {
    // The original claim and Stripe idempotency key survive a lost response.
    await releaseLease();
  }
  redirect(destination);
}
