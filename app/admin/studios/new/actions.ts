"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isAdmin } from "@/lib/admin";
import { parseNewStudioInput } from "@/lib/studios/new-studio";
import { hasLivePendingInvitation } from "@/lib/studios/owner-invite-conflict";
import { SUPPORTED_JURISDICTIONS } from "@/lib/billing/jurisdiction-setup";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { captureServerEvent } from "@/lib/analytics/server";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { welcomeNewAdminStudio } from "@/lib/email/send-welcome";

const BASE = "/admin/studios/new";

function fail(message: string): never {
  redirect(`${BASE}?error=${encodeURIComponent(message)}`);
}

export async function createStudioWithOwnerInvite(
  formData: FormData,
): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user)) {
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

  const country = formData.get("payment_country");
  const jurisdiction = SUPPORTED_JURISDICTIONS.find((pair) => pair.country === country);
  if (!jurisdiction) {
    fail("Choose the payment country and currency the owner confirmed.");
  }

  const billingArrangement = formData.get("billing_arrangement");
  const plan = formData.get("plan");
  if (
    (billingArrangement !== "pilot_agreement" && billingArrangement !== "complimentary") ||
    (plan !== "solo" && plan !== "studio")
  ) {
    fail("Choose the billing arrangement and plan agreed with the owner.");
  }
  const secondStudioConfirmed = formData.get("confirm_second_studio") === "yes";

  const enableOnboardingV2 = formData.get("enable_onboarding_v2") != null;

  await logAdminAction({
    actorUserId: user.id,
    actorEmail: user.email ?? null,
    action: "studio_created",
    targetType: "studio",
    outcome: "started",
    metadata: { slug: input.slug },
  });

  const admin = createAdminClient();

  const { data: slugTaken, error: slugErr } = await admin
    .from("studios")
    .select("id")
    .eq("slug", input.slug)
    .maybeSingle();
  if (slugErr) fail(`Could not verify slug: ${slugErr.message}`);
  if (slugTaken) fail(`Booking slug "${input.slug}" is already taken.`);

  const ownerEmailPattern = input.ownerEmail.replace(/[\\%_]/g, "\\$&");
  const { data: pendingInvites, error: dupErr } = await admin
    .from("pending_invitations")
    .select("*")
    .ilike("email", ownerEmailPattern)
    .eq("status", "pending");
  if (dupErr) fail("Could not verify invitations. Please try again.");
  if (hasLivePendingInvitation(pendingInvites, new Date())) {
    fail(
      `There is already a pending invitation for ${input.ownerEmail}. Resolve it before creating another studio for this owner.`,
    );
  }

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

  const { data: studio, error: studioErr } = await admin
    .from("studios")
    .insert({
      name: input.name,
      owner_email: input.ownerEmail,
      slug: input.slug,
      timezone: input.timezone,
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

  const { error: premarkErr } = await admin
    .from("studio_onboarding")
    .upsert({ studio_id: studio.id, completed_steps: ["timezone"] }, { onConflict: "studio_id" });
  if (premarkErr) {
    console.error(
      JSON.stringify({
        event: "new_studio_timezone_premark_failed",
        studio_id: studio.id,
        timestamp: new Date().toISOString(),
      }),
    );
  }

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

  captureServerEvent({
    actor: { kind: "studio", id: studio.id },
    event: "studio_created",
    properties: { studio_id: studio.id },
  });

  if (enableOnboardingV2) {
    await welcomeNewAdminStudio(admin, {
      studioId: studio.id,
      ownerDisplayName: input.ownerDisplayName,
      ownerEmail: input.ownerEmail,
      studioName: input.name,
      plan,
      invited: true,
      origin: getRequiredAppOrigin(),
    });
  }

  redirect(`${BASE}?created=${studio.id}`);
}
