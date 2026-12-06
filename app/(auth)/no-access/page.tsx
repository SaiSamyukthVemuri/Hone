import { PaymentConfirmation } from "@/components/billing/payment-confirmation";
import { beginStudioCheckout } from "./checkout-action";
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
import { receptionistDeskIsOff, receptionistRefusal, type EntrySupabase } from "@/lib/desk/entry";
import { frontDeskSwitchOnForAny } from "@/lib/rollouts/front-desk-switch";
import { DESK_NOT_ENABLED_REASON, isDeskEnabled } from "@/lib/desk/flag";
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
// renders NO app navigation and reads NO studio data, with one exception
// for a receptionist: whether Front Desk is switched on for one of their
// OWN studios (a boolean, through lib/rollouts/front-desk-switch.ts), which is what
// tells "no seat" from "Front Desk is off".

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
  if (memberships.length === 1) {
    // They have studio access; the gate is not for them.
    redirect("/dashboard");
  }
  const multiple = memberships.length > 1;
  // A receptionist whose studio invited them while this deployment has the desk off: a plain explanation.
  const deskOff =
    memberships.length === 0 &&
    (reason === DESK_NOT_ENABLED_REASON || (await receptionistDeskIsOff(supabase as unknown as EntrySupabase, user.id)));
  // ONE server-side reason code for a receptionist, from their OWN rows (row security), never from the editable reason. The desk guard sends a
  // refused receptionist here with reason front-desk-off whether the studio is off or they have no seat; the code tells the two apart.
  const refusal =
    memberships.length === 0 && !deskOff
      ? await receptionistRefusal(supabase as unknown as EntrySupabase, user.id, frontDeskSwitchOnForAny)
      : null;
  // Seated where Front Desk is on: they opened a practitioner or app page, which the front desk does not have.
  const deskOpen = refusal === "desk_only";
  const deskPaused = refusal === "front_desk_off" && isDeskEnabled();
  const deskNoSeat = refusal === "no_seat" && isDeskEnabled();
  // Rows, none active: the owner removed this receptionist.
  const deskEnded = refusal === "ended";
  // Safe, self-scoped copy for the reconciliation edge cases (no DB/Auth text,
  // no cross-tenant information). These only apply to a 0-membership user.
  const inviteIssue =
    !multiple &&
    (reason === "invite-conflict" || reason === "invite-ambiguous" || reason === "front-desk-unavailable");

  const heading = multiple
    ? "Choose a studio"
    : deskOff
      ? "Front Desk isn't available yet"
      : inviteIssue
      ? "We couldn't finish setting up your access"
      : deskOpen
      ? "This page isn't available in Front Desk"
      : deskPaused
      ? "Front Desk is off for this studio"
      : deskNoSeat
      ? "No receptionist seats are available. Ask your studio owner for help."
      : deskEnded
      ? "Your front desk access has ended"
      : "No studio access yet";
  const body = multiple
    ? "Your account is an active member of more than one studio. Choose which studio you want to work in. You can switch anytime from the account menu."
    : deskOff
      ? "Your invitation was accepted, but the front desk isn't switched on here yet. Please check back soon, or ask the studio owner."
      : reason === "invite-conflict"
      ? "This invitation couldn't be completed automatically. Please contact the studio or Hone support so it can be sorted out."
      : reason === "invite-ambiguous"
        ? "There is more than one pending invitation for your account. Please contact the studio or Hone support so it can be resolved."
        : reason === "front-desk-unavailable"
          ? "The front desk isn't available for this studio yet. Your invitation is still waiting. Please ask the studio owner, who can contact Hone."
        : deskOpen || deskNoSeat
          ? null
        : deskPaused
          ? "Front Desk isn't available for your studio right now. Ask the studio owner, who can contact Hone."
        : deskEnded
          ? "Your front desk access has ended. Ask the studio owner if you think this is a mistake."
        : "Hone is currently invite-only for supervised studios. Use the email address your studio invitation was sent to, or contact Hone if you believe you should have access.";

  // TWIN INTEGRATION (#1878 + the Front Desk pages): a receptionist's own page always wins over the paid-signup form, so a receptionist whose
  // desk is off, refused or ended never sees "Start your studio" (tests/app/no-access-front-desk-off.test.ts).
  const receptionistPage = deskOff || deskOpen || deskPaused || deskNoSeat || deskEnded;
  const purchase =
    !multiple && !inviteIssue && !receptionistPage && isSelfServeCheckoutEnabled(process.env);
  const pending = purchase && reason === "confirming-payment";
  const checkoutMessage: Record<string, string> = {
    "checkout-input": "Enter your name and studio name.",
    "checkout-open":
      "Another plan already has an open checkout. Resume that plan or try again after it expires.",
    "checkout-expired":
      "Your previous checkout expired. Choose your plan again.",
    "checkout-unavailable":
      "Checkout is temporarily unavailable. Please try again.",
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
          {pending
            ? "Confirming your payment"
            : purchase
              ? "Start your studio"
              : heading}
        </h1>

        {(pending || purchase || body !== null) && (
          <p
            className="mb-10 text-[16px] leading-[1.6]"
            style={{ color: PALETTE.muted }}
          >
            {pending
              ? "Once Stripe confirms your payment, Hone will open your studio setup automatically."
              : purchase
                ? "Enter your name and studio name. After payment, Hone will guide you through setup."
                : body}
          </p>
        )}

        {pending && (
          <PaymentConfirmation />
        )}
        {purchase && !pending && (
          <form
            action={beginStudioCheckout}
            className="mb-8 grid gap-4 text-left"
          >
            <label>
              Your name
              <input
                className="block w-full rounded border p-2"
                name="owner"
                required
                maxLength={100}
                autoComplete="name"
              />
            </label>
            <label>
              Studio name
              <input
                className="block w-full rounded border p-2"
                name="studio"
                required
                maxLength={100}
                autoComplete="organization"
              />
            </label>
            {plan ? <div><input type="hidden" name="plan" value={plan} />
              <strong>{PLANS[plan].label} · US${PLANS[plan].unitAmount / 100}/month</strong>
              <p>{teamAllowance(plan)}</p><a href="/pricing" className="underline">Change plan</a>
            </div> : <label>
              Monthly plan
              <select
                className="block w-full rounded border p-2"
                name="plan"
                defaultValue=""
                required
              >
                <option value="" disabled>
                  Choose a plan
                </option>
                {PLAN_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {PLANS[key].label} · US${PLANS[key].unitAmount / 100}/month
                    · {teamAllowance(key)}
                  </option>
                ))}
              </select>
            </label>}
            {reason && checkoutMessage[reason] && (
              <p role="alert">{checkoutMessage[reason]}</p>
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
              Back to Front Desk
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
