import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { planPriceLabel, checkoutAllowedFor, isSelfServeCheckoutEnabled, parsePlanKey, signupPageOpen } from "@/lib/subscriptions/plans";
import { selectedPlanFromQuery, SIGNUP_CHOICE_COOKIE, signedInBuyerPlanChoices } from "@/lib/subscriptions/plan-selection";
import { SignupFrame } from "@/components/billing/signup-frame";
import { cx, INTERACTIVE_CARD } from "@/components/ui/control-base";
import { botCheckSiteKey } from "@/lib/auth/bot-check";
import { createClient } from "@/lib/supabase/server";
import { listActiveStudioMemberships } from "@/lib/supabase/queries";
import { ExistingStudioChoice } from "./ExistingStudioChoice";
import { SignupForm } from "./SignupForm";
import { PrivacyNotice } from "@/app/_components/PrivacyNotice";

export const dynamic = "force-dynamic";

export const maxDuration = 45;

export const metadata: Metadata = {
  title: "Create your account",
  robots: { index: false, follow: false },
};

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string | string[]; returning?: string; reason?: string | string[]; code?: string | string[]; error_code?: string | string[] }>;
}) {
  if (!signupPageOpen(process.env)) notFound();
  const query = await searchParams;
  const asked = selectedPlanFromQuery(query.plan);
  const fromEmail = query.code !== undefined || query.error_code !== undefined;
  const remembered =
    fromEmail && !asked && query.returning === undefined ? (await cookies()).get(SIGNUP_CHOICE_COOKIE)?.value : undefined;
  const plan = asked ?? parsePlanKey(remembered);
  const returning = query.returning === "1" || remembered === "signin";
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (user) {
    if (!checkoutAllowedFor(process.env, user.email)) notFound();
    if (returning) redirect("/dashboard");
    if (!plan) {
      if (isSelfServeCheckoutEnabled(process.env)) redirect("/pricing");
      return <PlanChoiceForBuyer />;
    }
    const owned = (await listActiveStudioMemberships()).filter((m) => m.role === "owner");
    if (owned.length === 0) redirect("/no-access?plan=" + plan);
    const reason = typeof query.reason === "string" ? query.reason : undefined;
    return await ExistingStudioChoice({ plan, studios: owned, reason });
  }
  // Constraint: an email that also carries a link lands here; the callback signs the buyer in and brings them back.
  if (typeof query.code === "string") {
    const back = returning ? "/signup?returning=1" : plan ? "/signup?plan=" + plan : "/signup";
    redirect("/auth/callback?next=" + encodeURIComponent(back) + "&code=" + encodeURIComponent(query.code));
  }
  return (
    <>
      <SignupForm
        plan={returning ? null : plan}
        mode={returning ? "signin" : "start"}
        google={isSelfServeCheckoutEnabled(process.env)}
        linkRefused={query.error_code !== undefined}
        botCheckKey={botCheckSiteKey(process.env)}
      />
      <PrivacyNotice />
    </>
  );
}

function PlanChoiceForBuyer() {
  return (
    <SignupFrame step={2} title="Choose your plan">
      <ul className="grid gap-3">
        {signedInBuyerPlanChoices().map((choice) => (
          <li key={choice.plan}>
            <Link href={choice.href} prefetch={false} className={cx("block rounded-xl border border-line-strong bg-surface px-4 py-3 text-sm", INTERACTIVE_CARD)}>
              <strong className="font-semibold">{choice.label}</strong>
              <span className="block text-fg-muted">{planPriceLabel(choice.plan)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </SignupFrame>
  );
}
