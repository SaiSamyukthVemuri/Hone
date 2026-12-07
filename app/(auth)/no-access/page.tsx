import { PaymentConfirmation } from "@/components/billing/payment-confirmation";
import { beginStudioCheckout } from "./checkout-action";
import { PolicyConsentCheckbox } from "@/components/billing/policy-consent";
import { POLICY_CONSENT_REQUIRED } from "@/lib/subscriptions/policy-consent";
import {
  isSelfServeCheckoutEnabled,
  PLAN_KEYS,
  parsePlanKey,
  PLANS,
  teamAllowance,
} from "@/lib/subscriptions/plans";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { listActiveStudioMemberships } from "@/lib/supabase/queries";
import Link from "next/link";
import { deskEntryAvailable, type EntrySupabase } from "@/lib/desk/entry";
import { readGateAccount, type GateSupabase } from "@/lib/subscriptions/gate-account";
import { paidAwaitingAcceptance } from "@/lib/subscriptions/paid-awaiting-acceptance";
import { signOutFromGate, switchStudioAction } from "./actions";

// The checkout and restart server actions run under this page's ceiling. It keeps a request that holds the two-minute checkout
// lease from outliving it, and a restart request that may create a session (started within 60 s of its intent) from outliving
// the 120 s replacement fence. Tied to the lease in tests/lib/subscriptions/checkout-lease-time-bound.test.ts.
export const maxDuration = 45;

// Invite-only "no studio access yet" gate (PR #253). Hone is invite-only
// for supervised studios. A signed-in user with NO active practitioner
// row (e.g. an uninvited Google sign-in, auth.users exists but
// handle_new_user created no studio/practitioner) is sent here by the app
// shell guard (requirePractitionerWithStudio) instead of seeing a raw
// error or any studio data.
//
// This page does its OWN lightweight check (never calls
// requirePractitionerWithStudio, which would loop): no auth user ->
// /login; an active practitioner DOES exist -> /dashboard (they have
// access and should not be here); otherwise show the safe gate. It
// renders NO app navigation and reads NO studio data.

export const metadata = {
  title: "No studio access yet",
  robots: { index: false, follow: false },
};

const PALETTE = {
  bg: "#FAFAF7",
  ink: "#0A0A0A",
  muted: "#6B6B6B",
  rule: "#E5E2DA",
} as const;

export default async function NoAccessPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string; plan?: string }>;
}) {
  const { reason, plan: queryPlan } = await searchParams;
  const plan = parsePlanKey(queryPlan);
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    if (plan && isSelfServeCheckoutEnabled(process.env)) redirect("/signup?plan=" + plan);
    redirect("/login");
  }

  // Load active memberships (RLS-scoped, no .maybeSingle()). Exactly one active
  // studio -> they have access, send to /dashboard. Zero -> invite-only gate.
  // Two or more -> the studio chooser below.
  const memberships = await listActiveStudioMemberships();
  // Sam (6 Dec): an owner who chose a plan is never returned to their studio silently. /signup shows the choice.
  if (plan && isSelfServeCheckoutEnabled(process.env) && memberships.some((m) => m.role === "owner")) {
    redirect("/signup?plan=" + plan);
  }
  if (memberships.length === 1) {
    // They have studio access; the gate is not for them.
    redirect("/dashboard");
  }
  const multiple = memberships.length > 1;
  // The front desk, when it is switched on and this person is an active receptionist (no read at all while it is off).
  const deskOpen = memberships.length === 0 && (await deskEntryAvailable(supabase as unknown as EntrySupabase, user.id));
  // Safe, self-scoped copy for the reconciliation edge cases (no DB/Auth text,
  // no cross-tenant information). These only apply to a 0-membership user.
  const inviteIssue =
    !multiple &&
    (reason === "invite-conflict" || reason === "invite-ambiguous");

  const heading = multiple
    ? "Choose a studio"
    : inviteIssue
      ? "We couldn't finish setting up your access"
      : "No studio access yet";
  const body = multiple
    ? "Your account is an active member of more than one studio. Choose which studio you want to work in. You can switch anytime from the account menu."
    : reason === "invite-conflict"
      ? "This invitation couldn't be completed automatically. Please contact the studio or Hone support so it can be sorted out."
      : reason === "invite-ambiguous"
        ? "There is more than one pending invitation for your account. Please contact the studio or Hone support so it can be resolved."
        : "Hone is currently invite-only for supervised studios. Use the email address your studio invitation was sent to, or contact Hone if you believe you should have access.";

  // Self-serve checkout on, no studio yet: who is this? (HON-70, Sam's rules of 6 Dec 2026; tests/app/no-access-receptionist-and-bound-purchase.test.ts.)
  //  - A receptionist, in any state (an active, ended or refused receptionist row, a pending receptionist invitation, or a read that could
  //    not tell): NEVER the paid-signup form. They follow their own invitation and Front Desk journey.
  //  - An owner whose payment 0424 bound to the studio the operator made first: the studio is ready, so stop waiting and send them to accept
  //    the owner invitation. The paid state is read (service role) only when their one pending invitation is an owner's.
  const selfServe = !multiple && !inviteIssue && isSelfServeCheckoutEnabled(process.env);
  const gate = selfServe ? await readGateAccount(supabase as unknown as GateSupabase, user.id) : null;
  const receptionistPage = !!gate?.receptionist;
  const readyStudio =
    selfServe && !receptionistPage && gate?.ownerInvitationStudio && user.email && user.email_confirmed_at &&
    (await paidAwaitingAcceptance(user.email))
      ? gate.ownerInvitationStudio
      : null;
  const purchase = selfServe && !receptionistPage && readyStudio === null;
  const pending = purchase && reason === "confirming-payment";
  const receptionistBody =
    gate?.receptionistKind === "row"
      ? "This is a studio's front desk account. Your studio owner manages its access."
      : gate?.receptionistKind === "invitation"
        ? "You have a front desk invitation from a studio. Your studio owner manages your access."
        : null;
  const checkoutMessage: Record<string, string> = {
    "checkout-input": "Choose Solo or Studio.",
    "checkout-open":
      "Another plan already has an open checkout. Resume that plan or try again after it expires.",
    "checkout-expired":
      "Your previous checkout expired. Choose your plan again.",
    "checkout-unavailable":
      "Checkout is temporarily unavailable. Please try again.",
    "checkout-consent": POLICY_CONSENT_REQUIRED,
    // Twin, 7 Dec: claim_hone_signup refuses an account that may not buy a new studio (a pending invitation, an active
    // membership or receptionist row). Never return the form silently: say why, and send an invited owner to their invitation.
    "another-ineligible": gate?.ownerInvitationStudio
      ? `You have an invitation to ${gate.ownerInvitationStudio}, so this account can’t buy a new studio. Accept your invitation to open it.`
      : "This account can’t start a new studio. Email hello@hone.care.",
  };

  return (
    <main
      style={{
        backgroundColor: PALETTE.bg,
        color: PALETTE.ink,
        fontFeatureSettings: '"cv11"',
      }}
      className="flex min-h-screen items-center justify-center px-6 font-[var(--font-inter)]"
    >
      <div className="mx-auto w-full max-w-[440px] py-12 text-center">
        <span
          className="font-[var(--font-fraunces)] mb-10 inline-block text-[28px] font-bold leading-none"
          style={{ letterSpacing: "-0.02em", color: PALETTE.ink }}
        >
          Hone
        </span>

        <h1
          className="font-[var(--font-fraunces)] mb-6 text-[32px] font-bold leading-[1.05]"
          style={{ letterSpacing: "-0.02em", color: PALETTE.ink }}
        >
          {readyStudio !== null
            ? "Your studio is ready"
            : pending
              ? "Confirming your payment"
              : purchase
                ? "Start your studio"
                : heading}
        </h1>

        <p
          className="mb-10 text-[16px] leading-[1.6]"
          style={{ color: PALETTE.muted }}
        >
          {readyStudio !== null
            ? `Your payment is confirmed and ${readyStudio} is ready. Accept your owner invitation to open it.`
            : pending
              ? "Once Stripe confirms your payment, Hone will open your studio setup automatically."
              : purchase
                ? "Choose your plan and pay with Stripe. You add your studio details after payment."
                : (receptionistBody ?? body)}
        </p>

        {readyStudio !== null && (
          <div className="mb-8 flex flex-col items-center gap-3">
            <Link
              href="/accept-invitation"
              prefetch={false}
              className="inline-flex items-center justify-center px-7 py-3 text-[14px] font-medium"
              style={{ backgroundColor: PALETTE.ink, color: PALETTE.bg }}
            >
              Accept your invitation
            </Link>
            <p className="text-[14px]" style={{ color: PALETTE.muted }}>
              If Hone emailed you an invitation, its link opens the same page.
            </p>
          </div>
        )}
        {pending && (
          <PaymentConfirmation />
        )}
        {purchase && !pending && (
          <form
            action={beginStudioCheckout}
            className="mb-8 grid gap-4 text-left"
          >
            <fieldset className="grid gap-2">
              <legend className="font-medium">Your plan</legend>
              {PLAN_KEYS.map((key) => (
                <label key={key} className="flex items-start gap-2 rounded border p-3">
                  <input type="radio" name="plan" value={key} defaultChecked={plan === key} required />
                  <span>
                    <strong>
                      {PLANS[key].label} · US${PLANS[key].unitAmount / 100}/month
                    </strong>
                    <span className="block text-sm">{teamAllowance(key)}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <PolicyConsentCheckbox />
            {reason && checkoutMessage[reason] && (
              <p role="alert">{checkoutMessage[reason]}</p>
            )}
            {reason === "another-ineligible" && gate?.ownerInvitationStudio && (
              <Link href="/accept-invitation" prefetch={false} className="text-center underline">
                Accept your invitation
              </Link>
            )}
            <button
              className="rounded bg-neutral-900 p-3 text-white"
              type="submit"
            >
              Continue to Stripe
            </button>
          </form>
        )}
        {multiple && (
          <div className="mb-10 flex flex-col items-stretch gap-3">
            {memberships.map((m) => (
              <form key={m.studioId} action={switchStudioAction}>
                <input type="hidden" name="studio_id" value={m.studioId} />
                <button
                  type="submit"
                  className="flex w-full flex-col items-start gap-0.5 px-5 py-3 text-left transition-opacity hover:opacity-80"
                  style={{ border: `1px solid ${PALETTE.ink}` }}
                >
                  <span
                    className="text-[16px] font-medium"
                    style={{ color: PALETTE.ink }}
                  >
                    {m.studioName}
                  </span>
                  <span
                    className="text-[13px]"
                    style={{ color: PALETTE.muted }}
                  >
                    {m.role === "owner" ? "Owner" : "Practitioner"}
                  </span>
                </button>
              </form>
            ))}
          </div>
        )}

        {deskOpen && (
          <p className="mb-6 text-[15px]">
            <Link href="/desk" prefetch={false} className="underline">
              Open the front desk
            </Link>
          </p>
        )}

        <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:justify-center">
          <form action={signOutFromGate}>
            <button
              type="submit"
              className="w-full px-7 py-3 text-[14px] font-medium uppercase transition-opacity hover:opacity-90 sm:w-auto"
              style={{
                backgroundColor: PALETTE.ink,
                color: PALETTE.bg,
                letterSpacing: "0.12em",
              }}
            >
              Sign out
            </button>
          </form>
          <a
            href="mailto:hello@hone.care?subject=Hone%20access%20request"
            className="inline-flex w-full items-center justify-center px-7 py-3 text-[14px] font-medium uppercase transition-colors hover:opacity-70 sm:w-auto"
            style={{
              border: `1px solid ${PALETTE.ink}`,
              color: PALETTE.ink,
              letterSpacing: "0.12em",
            }}
          >
            Contact Hone
          </a>
        </div>
      </div>
    </main>
  );
}
