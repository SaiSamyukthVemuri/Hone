import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { isSelfServeCheckoutEnabled } from "@/lib/subscriptions/plans";
import { selectedPlanFromQuery } from "@/lib/subscriptions/plan-selection";
import { createClient } from "@/lib/supabase/server";
import { listActiveStudioMemberships } from "@/lib/supabase/queries";
import { ExistingStudioChoice } from "./ExistingStudioChoice";
import { SignupForm } from "./SignupForm";

export const dynamic = "force-dynamic";

// An existing owner's "create another studio" checkout (beginAnotherStudioCheckout) runs under this page's ceiling, which keeps a
// request holding the two-minute checkout lease from outliving it (the same bound as /no-access and Settings, Subscription).
// Tied to the lease in tests/lib/subscriptions/checkout-lease-time-bound.test.ts.
export const maxDuration = 45;

export const metadata: Metadata = {
  title: "Create your account",
  robots: { index: false, follow: false },
};

// HON-70 account step (PROPOSED, flag-gated). With the flag off this route is
// a 404 and nothing links to it.
export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string | string[]; returning?: string; reason?: string | string[] }>;
}) {
  if (!isSelfServeCheckoutEnabled(process.env)) notFound();
  const query = await searchParams;
  const plan = selectedPlanFromQuery(query.plan);
  const returning = query.returning === "1";
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (user) {
    if (returning) redirect("/dashboard");
    if (!plan) redirect("/pricing");
    // Sam (6 Dec): an owner is never returned to their studio silently; they choose. Anyone else continues to purchase.
    const owned = (await listActiveStudioMemberships()).filter((m) => m.role === "owner");
    if (owned.length === 0) redirect("/no-access?plan=" + plan);
    const reason = typeof query.reason === "string" ? query.reason : undefined;
    return await ExistingStudioChoice({ plan, studios: owned, reason });
  }
  // The plan is chosen in the form; a link without one opens the choice.
  return <SignupForm plan={returning ? null : plan} mode={returning ? "signin" : "start"} />;
}
