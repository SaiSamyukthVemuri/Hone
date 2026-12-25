import { PaymentConfirmation } from "@/components/billing/payment-confirmation";
import { beginStudioCheckout } from "./checkout-action";
import { PendingButton } from "@/components/pending-button";
import { PurchaseReview } from "@/components/billing/purchase-review";
import { SignupFrame } from "@/components/billing/signup-frame";
import { CHARGE_CONSENT_REQUIRED } from "@/lib/subscriptions/charge-consent";
import { POLICY_CONSENT_REQUIRED, POLICY_NOT_IN_FORCE } from "@/lib/subscriptions/policy-consent";
import { parseStudioCountry, STUDIO_COUNTRY_REQUIRED } from "@/lib/billing/signup-country";
import {
  checkoutAllowedFor,
  isSelfServeCheckoutEnabled,
  parsePlanKey,
} from "@/lib/subscriptions/plans";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { listActiveStudioMemberships } from "@/lib/supabase/queries";
import { closedStudioName } from "@/lib/commercial/closed-studio";
import Link from "next/link";
import { EndIdentityForm } from "@/components/end-identity-form";
import { deskEntryAvailable, type EntrySupabase } from "@/lib/desk/entry";
import { readGateAccount, type GateSupabase } from "@/lib/subscriptions/gate-account";
import { paidAwaitingAcceptance } from "@/lib/subscriptions/paid-awaiting-acceptance";
import { signOutFromGate, switchStudioAction } from "./actions";

export const maxDuration = 45;

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ plan?: string }> }) {
  return {
    title: parsePlanKey((await searchParams).plan) ? "Review your subscription" : "No studio access yet",
    robots: { index: false, follow: false },
  };
}

const PALETTE = {
  bg: "#FAFAF7",
  ink: "#0A0A0A",
  muted: "#6B6B6B",
  rule: "#E5E2DA",
} as const;

export default async function NoAccessPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string; plan?: string; country?: string }>;
}) {
  const { reason, plan: queryPlan, country } = await searchParams;
  const plan = parsePlanKey(queryPlan);
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    if (plan && isSelfServeCheckoutEnabled(process.env)) redirect("/signup?plan=" + plan);
    redirect("/login");
  }

  const memberships = await listActiveStudioMemberships();
  if (plan && checkoutAllowedFor(process.env, user.email) && memberships.some((m) => m.role === "owner")) {
    redirect("/signup?plan=" + plan);
  }
  if (memberships.length === 1) {
    redirect("/dashboard");
  }
  const multiple = memberships.length > 1;
  const closedStudio = memberships.length === 0 ? await closedStudioName(user.id) : null;
  const deskOpen = memberships.length === 0 && (await deskEntryAvailable(supabase as unknown as EntrySupabase, user.id));
  const inviteIssue =
    !multiple &&
    (reason === "invite-conflict" || reason === "invite-ambiguous");

  const heading = multiple
    ? "Choose a studio"
    : closedStudio !== null
      ? "This studio is closed for now"
    : inviteIssue
      ? "We couldn't finish setting up your access"
      : "No studio access yet";
  const body = multiple
    ? "Your account is an active member of more than one studio. Choose which studio you want to work in. You can switch anytime from the account menu."
    : closedStudio !== null
      ? `Hone has paused access to ${closedStudio}. Its records are kept. Contact Hone to ask about it.`
    : reason === "invite-conflict"
      ? "This invitation couldn't be completed automatically. Please contact the studio or Hone support so it can be sorted out."
      : reason === "invite-ambiguous"
        ? "There is more than one pending invitation for your account. Please contact the studio or Hone support so it can be resolved."
        : "Hone is currently invite-only for supervised studios. Use the email address your studio invitation was sent to, or contact Hone if you believe you should have access.";

  const selfServe = !multiple && !inviteIssue && closedStudio === null && checkoutAllowedFor(process.env, user.email);
  const gate = selfServe ? await readGateAccount(supabase as unknown as GateSupabase, user.id) : null;
  // Security: a studio's pending invitation never blocks a purchase (AUD1878-06); buying revokes it.
  const receptionistPage = !!gate?.receptionist && gate.receptionistKind !== "invitation";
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
      "You already have an open checkout for another plan or country. Resume it or try again after it expires.",
    "checkout-expired":
      "Your previous checkout has ended. Choose your plan again.",
    "checkout-close":
      "Stripe did not confirm that your earlier payment page is closed, so we opened no new one. Try again in a few minutes.",
    "checkout-unavailable":
      "Checkout is temporarily unavailable. Please try again.",
    "checkout-consent": POLICY_CONSENT_REQUIRED,
    "checkout-terms": POLICY_NOT_IN_FORCE,
    "checkout-charge": CHARGE_CONSENT_REQUIRED,
    "checkout-country": STUDIO_COUNTRY_REQUIRED,
    "another-ineligible": gate?.ownerInvitationStudio
      ? `You have an invitation to ${gate.ownerInvitationStudio}, so this account can’t buy a new studio. Accept your invitation to open it.`
      : "This account can’t start a new studio. Email hello@hone.care.",
  };

  if (purchase) {
    const account = (
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="min-w-0 break-words">Signed in as {user.email}</span>
        <span className="flex gap-4">
          <EndIdentityForm action={signOutFromGate}>
            <button type="submit" className="inline-flex min-h-[44px] cursor-pointer items-center underline underline-offset-2">Sign out</button>
          </EndIdentityForm>
          <a href="mailto:hello@hone.care" className="inline-flex min-h-[44px] items-center underline underline-offset-2">Contact Hone</a>
        </span>
      </div>
    );
    if (pending) {
      return (
        <SignupFrame step={3} title="Confirming your payment" intro="Once Stripe confirms your payment, Hone will open your studio setup automatically." footer={account}>
          <PaymentConfirmation />
        </SignupFrame>
      );
    }
    return (
      <SignupFrame wide step={2} title="Review your subscription" intro="Next, Stripe asks for your card and billing address. You add your studio details after you pay." footer={account}>
        <form action={beginStudioCheckout} className="grid gap-6">
          {reason && checkoutMessage[reason] && (
            <p role="alert" className="rounded-lg border border-line-strong bg-surface px-4 py-3 text-sm">{checkoutMessage[reason]}</p>
          )}
          {reason === "another-ineligible" && gate?.ownerInvitationStudio && (
            <Link href="/accept-invitation" prefetch={false} className="text-sm underline">
              Accept your invitation
            </Link>
          )}
          {gate?.receptionistKind === "invitation" && (
            <p className="text-sm text-fg-muted">You also have a front desk invitation from a studio; buying your own studio cancels it.</p>
          )}
          <PurchaseReview plan={plan} country={parseStudioCountry(country ?? null)} />
          <PendingButton variant="primary" fullWidth>Continue to Stripe</PendingButton>
        </form>
      </SignupFrame>
    );
  }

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
          {readyStudio !== null ? "Your studio is ready" : heading}
        </h1>

        <p
          className="mb-10 text-[16px] leading-[1.6]"
          style={{ color: PALETTE.muted }}
        >
          {readyStudio !== null
            ? `Your payment is confirmed and ${readyStudio} is ready. Accept your owner invitation to open it.`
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
          <EndIdentityForm action={signOutFromGate}>
            <button
              type="submit"
              className="w-full px-7 py-3 text-[14px] font-medium uppercase transition-opacity hover:opacity-90 sm:w-auto"
              style={{
                border: `1px solid ${PALETTE.ink}`,
                backgroundColor: readyStudio !== null ? "transparent" : PALETTE.ink,
                color: readyStudio !== null ? PALETTE.ink : PALETTE.bg,
                letterSpacing: "0.12em",
              }}
            >
              Sign out
            </button>
          </EndIdentityForm>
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
