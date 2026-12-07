"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAdmin } from "@/lib/admin";
import { parseNewStudioInput } from "@/lib/studios/new-studio";
import { SUPPORTED_JURISDICTIONS } from "@/lib/billing/jurisdiction-setup";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { captureServerEvent } from "@/lib/analytics/server";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { welcomeNewAdminStudio } from "@/lib/email/send-welcome";

const BASE = "/admin/studios/new";

// redirect() throws NEXT_REDIRECT; this action is NOT wrapped in try/catch, so
// the throw propagates correctly. Typed `never` so control-flow narrowing
// treats everything after a fail() as unreachable.
function fail(message: string): never {
  redirect(`${BASE}?error=${encodeURIComponent(message)}`);
}

// Operator-only studio creation. Record the confirmed payment country and
// currency before inviting the owner so Stripe onboarding uses the correct platform.
// The owner practitioner row is NEVER inserted here. It is created by the
// existing handle_new_user() trigger (migration 0081) on the owner's first
// invited sign-in, which stamps terms/privacy acceptance.
export async function createStudioWithOwnerInvite(
  formData: FormData,
): Promise<void> {
  // Operator gate. Defense-in-depth over app/admin/layout.tsx's isAdmin check;
  // this re-check is the real gate (matches app/admin/actions.ts assertAdmin).
  // isAdmin is fail-closed in production (empty ADMIN_EMAILS -> deny everyone).
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user.email)) {
    // Record the blocked attempt (an authenticated non-admin reaching an admin
    // action) with the actor's own id/email; safe metadata only.
    await logAdminAction({
      actorUserId: user?.id ?? null,
      actorEmail: user?.email ?? null,
      action: "studio_created",
      targetType: "studio",
      outcome: "blocked",
    });
    throw new Error("Not authorized.");
  }

  const parsed = parseNewStudioInput({
    name: formData.get("name"),
    slug: formData.get("slug"),
    ownerDisplayName: formData.get("owner_display_name"),
    ownerEmail: formData.get("owner_email"),
    timezone: formData.get("timezone"),
    bookingDescription: formData.get("booking_description"),
    address: formData.get("address"),
  });
  if (!parsed.ok) fail(parsed.error);
  const input = parsed.value;

  // HON-87 (Sam, 6 Dec): every studio has a payment country, and its currency follows from it (US means usd).
  const country = formData.get("payment_country");
  const jurisdiction = SUPPORTED_JURISDICTIONS.find((pair) => pair.country === country);
  if (!jurisdiction) {
    fail("Choose the payment country and currency the owner confirmed.");
  }

  // HON-87: an explicit billing arrangement and plan. A studio made here is not a self-serve subscription.
  const billingArrangement = formData.get("billing_arrangement");
  const plan = formData.get("plan");
  if (
    (billingArrangement !== "pilot_agreement" && billingArrangement !== "complimentary") ||
    (plan !== "solo" && plan !== "studio")
  ) {
    fail("Choose the billing arrangement and plan agreed with the owner.");
  }
  const secondStudioConfirmed = formData.get("confirm_second_studio") === "yes";

  // Onboarding v2 (guided welcome email + auto-opening wizard) is opt-in per
  // studio during rollout. When the operator does NOT enable it, this action's
  // observable behaviour is byte-for-byte today's: flag stays false (default),
  // NO welcome email, NO studio_onboarding seed row.
  const enableOnboardingV2 = formData.get("enable_onboarding_v2") != null;

  // Highest-risk admin write: log a 'started' event before the writes so a trail
  // exists even if the terminal event fails. Safe metadata only (slug is the
  // public booking slug; owner email/name are deliberately NOT logged).
  await logAdminAction({
    actorUserId: user.id,
    actorEmail: user.email ?? null,
    action: "studio_created",
    targetType: "studio",
    outcome: "started",
    metadata: { slug: input.slug },
  });

  // Service-role: studios has NO INSERT policy and pending_invitations INSERT
  // is owner-only, so RLS blocks the operator (who is not yet an owner of this
  // studio) on both tables. Reached ONLY after the isAdmin gate above. This is
  // the same path the manual runbook uses ("Creation happens via service
  // role").
  const admin = createAdminClient();

  // Friendly pre-checks (the DB also enforces both: studios_slug_unique, and
  // the partial unique index on lower(email) where status='pending').
  const { data: slugTaken, error: slugErr } = await admin
    .from("studios")
    .select("id")
    .eq("slug", input.slug)
    .maybeSingle();
  if (slugErr) fail(`Could not verify slug: ${slugErr.message}`);
  if (slugTaken) fail(`Booking slug "${input.slug}" is already taken.`);

  // Case-insensitive exact match (the DB unique index is on lower(email), and
  // existing invites may be stored mixed-case). Escape ILIKE wildcards (% and
  // _) so an email whose local part contains them: e.g. first_last@x.com,
  // cannot over-match unrelated invitations.
  const ownerEmailPattern = input.ownerEmail.replace(/[\\%_]/g, "\\$&");
  const { data: dupInvite, error: dupErr } = await admin
    .from("pending_invitations")
    .select("id")
    .ilike("email", ownerEmailPattern)
    .eq("status", "pending")
    .maybeSingle();
  if (dupErr) fail(`Could not verify invitations: ${dupErr.message}`);
  if (dupInvite) {
    fail(
      `There is already a pending invitation for ${input.ownerEmail}. Resolve it before creating another studio for this owner.`,
    );
  }

  // HON-87: a second studio for the same owner is never a side effect. When this email already owns a studio, or has
  // an open, held or paid self-serve purchase, the operator must confirm a second studio explicitly. If a Checkout is
  // still open, its payment will pay for THIS studio rather than create another (0424).
  const { data: ownerState, error: ownerStateErr } = await admin.rpc("hone_owner_signup_state", {
    p_email: input.ownerEmail,
  });
  const state = ownerState as { owned_studios?: number; open_attempt?: boolean; held_attempt?: boolean; paid_attempt?: boolean } | null;
  if (ownerStateErr || !state) fail("Could not check this owner's existing studios. Nothing was created.");
  const hasStudioOrPurchase =
    (state.owned_studios ?? 0) > 0 || state.open_attempt === true || state.held_attempt === true || state.paid_attempt === true;
  if (hasStudioOrPurchase && !secondStudioConfirmed) {
    fail(
      `${input.ownerEmail} already has a studio or a paid signup. To give this owner a second studio, tick "Create a second studio for this owner" and submit again. A Checkout still open will then pay for the new studio.`,
    );
  }

  // 1. Create the studio. Only name + owner_email + slug + timezone are set;
  //    every other column keeps its safe default (fees NULL, no Stripe
  //    coupling, confirmation/reminder emails on, horizon 3mo). No fee or
  //    legal_entity_name columns are touched.
  const { data: studio, error: studioErr } = await admin
    .from("studios")
    .insert({
      name: input.name,
      owner_email: input.ownerEmail,
      slug: input.slug,
      timezone: input.timezone,
      // Service-role insert bypasses the operator-only guard trigger (which
      // only blocks browser roles), and the guard is BEFORE UPDATE anyway, so
      // setting the flag at INSERT is safe. Omitted -> column default false.
      ...(enableOnboardingV2 ? { onboarding_v2_enabled: true } : {}),
      ...(input.bookingDescription
        ? { booking_description: input.bookingDescription }
        : {}),
      ...(input.address ? { address: input.address } : {}),
    })
    .select("id")
    .single();
  if (studioErr || !studio) {
    await logAdminAction({
      actorUserId: user.id,
      actorEmail: user.email ?? null,
      action: "studio_created",
      targetType: "studio",
      outcome: "failed",
      metadata: { slug: input.slug, reason: "studio_insert_failed" },
    });
    fail(`Failed to create studio: ${studioErr?.message ?? "unknown error"}`);
  }

  // Both writes must succeed before the owner can be invited by email.
  const actor = user;
  async function failSetup(
    studioId: string,
    reason: "payment_jurisdiction_failed" | "owner_invite_failed" | "owner_needs_confirmation",
    message: string,
  ): Promise<never> {
    const { error: cleanupErr } = await admin
      .from("studios")
      .delete()
      .eq("id", studioId);
    if (cleanupErr) {
      // Rare: a setup write failed and the rollback delete failed. Log the
      // orphaned studio id (no owner/practitioner/clients; it consumes its
      // unique slug) so it is discoverable for manual cleanup rather than
      // silently stranded. No client data or secrets in the log line.
      console.error(
        JSON.stringify({
          event: "new_studio_orphan_cleanup_failed",
          studio_id: studioId,
          timestamp: new Date().toISOString(),
        }),
      );
    }
    await logAdminAction({
      actorUserId: actor.id,
      actorEmail: actor.email ?? null,
      studioId,
      targetType: "studio",
      targetId: studioId,
      action: "studio_created",
      outcome: "failed",
      metadata: { slug: input.slug, reason },
    });
    return fail(message);
  }

  if (jurisdiction) {
    const { data, error } = await admin.rpc("set_studio_payment_jurisdiction", {
      p_studio_id: studio.id,
      p_payment_country: jurisdiction.country,
      p_payment_currency: jurisdiction.currency,
      p_actor: user.id,
      p_reason: "Set payment country and currency during admin studio creation",
      p_verification_reference: "Studio owner confirmed the business country and charge currency to the admin during onboarding",
    }).single<{ out_result: string; out_payment_country: string; out_payment_currency: string }>();
    if (
      error ||
      data?.out_result !== "initialized" ||
      data.out_payment_country !== jurisdiction.country ||
      data.out_payment_currency !== jurisdiction.currency
    ) {
      return failSetup(studio.id, "payment_jurisdiction_failed", "Could not save the payment country and currency. The owner was not invited.");
    }
  }

  // Codex P2 4818364629: the owner check above and this invitation are separate requests, so a paid signup can complete in
  // between. The invitation is made by one command (0430 hone_admin_invite_studio_owner) under the owner lock that paid
  // provisioning also holds: it re-reads what this email owns or is buying (ignoring the studio just made) and, unless a
  // second studio was confirmed, refuses rather than invite. Then the studio just made is deleted: never a second studio by
  // accident. If the invitation lands first, provisioning finds it and pays for THIS studio (0424).
  const { data: invited, error: inviteErr } = await admin.rpc("hone_admin_invite_studio_owner", {
    p_studio: studio.id,
    p_email: input.ownerEmail,
    p_display_name: input.ownerDisplayName,
    p_second_studio: secondStudioConfirmed,
  });
  if (!inviteErr && invited === "needs_confirmation") {
    return failSetup(
      studio.id,
      "owner_needs_confirmation",
      `${input.ownerEmail} now has a studio or a paid signup. The studio was not kept. To give this owner a second studio, tick "Create a second studio for this owner" and submit again.`,
    );
  }
  if (inviteErr || invited !== "invited") {
    return failSetup(studio.id, "owner_invite_failed", "Failed to create the owner invitation. The studio was not kept.");
  }

  await logAdminAction({
    actorUserId: user.id,
    actorEmail: user.email ?? null,
    studioId: studio.id,
    targetType: "studio",
    targetId: studio.id,
    action: "studio_created",
    outcome: "succeeded",
    metadata: {
      slug: input.slug,
      billing_arrangement: billingArrangement,
      plan,
      payment_country: jurisdiction.country,
      second_studio: hasStudioOrPurchase,
    },
  });

  // Product-funnel entry event. Studio actor (no owner practitioner UUID exists
  // yet: created later by handle_new_user on first sign-in). Non-blocking,
  // post-response, only the already-allowlisted studio_id property. This is
  // operator/product telemetry, independent of the per-studio onboarding flag.
  captureServerEvent({
    actor: { kind: "studio", id: studio.id },
    event: "studio_created",
    properties: { studio_id: studio.id },
  });

  // The owner's ONE "Welcome to Hone" email (Sam, 6 Dec, #1878, 0430), for every operator-made studio: its link is the
  // owner invitation's acceptance page, where they still sign in and confirm the current policies. Owed durably first, so a
  // failed send is retried by the cron and a second one is never sent. Onboarding v2 studios also get studio_onboarding
  // stamped, as before. Best-effort: the studio and the invitation already succeeded, and this never throws.
  await welcomeNewAdminStudio(admin, {
    studioId: studio.id,
    ownerDisplayName: input.ownerDisplayName,
    ownerEmail: input.ownerEmail,
    studioName: input.name,
    plan,
    invited: true,
    origin: getRequiredAppOrigin(),
    onboarding: enableOnboardingV2,
  });

  redirect(`${BASE}?created=${studio.id}`);
}
