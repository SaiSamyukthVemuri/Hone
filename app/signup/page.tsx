import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { billingRuntimeEnabled, checkoutAllowedFor, isSelfServeCheckoutEnabled } from "@/lib/subscriptions/plans";
import { selectedPlanFromQuery } from "@/lib/subscriptions/plan-selection";
import { createClient } from "@/lib/supabase/server";
import { listActiveStudioMemberships } from "@/lib/supabase/queries";
import { ExistingStudioChoice } from "./ExistingStudioChoice";
import { SignupForm } from "./SignupForm";

export const dynamic = "force-dynamic";

export const maxDuration = 45;

export const metadata: Metadata = {
  title: "Create your account",
  robots: { index: false, follow: false },
};

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string | string[]; returning?: string; reason?: string | string[] }>;
}) {
  if (!billingRuntimeEnabled(process.env)) notFound();
  const query = await searchParams;
  const plan = selectedPlanFromQuery(query.plan);
  const returning = query.returning === "1";
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (user) {
    if (!checkoutAllowedFor(process.env, user.email)) notFound();
    if (returning) redirect("/dashboard");
    if (!plan) redirect("/pricing");
    const owned = (await listActiveStudioMemberships()).filter((m) => m.role === "owner");
    if (owned.length === 0) redirect("/no-access?plan=" + plan);
    const reason = typeof query.reason === "string" ? query.reason : undefined;
    return await ExistingStudioChoice({ plan, studios: owned, reason });
  }
  return (
    <SignupForm
      plan={returning ? null : plan}
      mode={returning ? "signin" : "start"}
      google={isSelfServeCheckoutEnabled(process.env)}
    />
  );
}
