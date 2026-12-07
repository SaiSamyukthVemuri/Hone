import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";

export type CardAuthorizationStatus =
  | {
      kind: "authorization_unverified";
    }
  | {
      kind: "no_live_template";
    }
  | {
      kind: "unsigned";
      templateId: string;
      templateVersion: number;
    }
  | {
      kind: "signed_out_of_date";
      templateId: string;
      templateVersion: number;
      signedVersion: number;
      historicalSignatureId: string;
      historicalSignedAt: string;
    }
  | {
      kind: "signed_current";
      templateId: string;
      templateVersion: number;
      signatureId: string;
      signedAt: string;
    };

export async function getCardAuthorizationStatus(args: {
  studioId: string;
  clientId: string;
}): Promise<CardAuthorizationStatus> {
  const admin = createAdminClient();

  const { data: template, error: templateErr } = await admin
    .from("consent_form_templates")
    .select("id, version")
    .eq("studio_id", args.studioId)
    .eq("is_live", true)
    .eq("status", "active")
    .eq("form_type", "card_authorization")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (templateErr) {
    return { kind: "authorization_unverified" };
  }
  if (!template) {
    return { kind: "no_live_template" };
  }

  const { data: signature, error: signatureErr } = await admin
    .from("client_consent_signatures")
    .select("id, template_version, signed_at")
    .eq("studio_id", args.studioId)
    .eq("client_id", args.clientId)
    .eq("template_id", template.id)
    .order("signed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (signatureErr) {
    return { kind: "authorization_unverified" };
  }
  if (!signature) {
    return {
      kind: "unsigned",
      templateId: template.id,
      templateVersion: template.version,
    };
  }

  if (signature.template_version !== template.version) {
    return {
      kind: "signed_out_of_date",
      templateId: template.id,
      templateVersion: template.version,
      signedVersion: signature.template_version,
      historicalSignatureId: signature.id,
      historicalSignedAt: signature.signed_at,
    };
  }

  return {
    kind: "signed_current",
    templateId: template.id,
    templateVersion: template.version,
    signatureId: signature.id,
    signedAt: signature.signed_at,
  };
}

export type ChargeReadyCardAuthorizationStatus =
  | { kind: "authorization_unverified" }
  | { kind: "no_live_template" }
  | {
      kind: "unsigned";
      templateId: string;
      templateVersion: number;
    }
  | {
      kind: "signed_out_of_date";
      templateId: string;
      templateVersion: number;
      signedVersion: number;
      historicalSignatureId: string;
      historicalSignedAt: string;
    }
  | {
      kind: "signed_current_but_card_pointer_stale";
      templateId: string;
      templateVersion: number;
      signatureId: string;
      signedAt: string;
      cardId: string;
      cardPointerSignatureId: string | null;
    }
  | {
      kind: "signed_current";
      templateId: string;
      templateVersion: number;
      signatureId: string;
      signedAt: string;
    };

export async function getChargeReadyCardAuthorizationStatus(args: {
  studioId: string;
  clientId: string;
}): Promise<ChargeReadyCardAuthorizationStatus> {
  const base = await getCardAuthorizationStatus(args);
  if (base.kind !== "signed_current") {
    return base;
  }

  const admin = createAdminClient();
  const livemode = inferStripeLivemode();
  const { data: card, error: cardErr } = await admin
    .from("client_payment_methods")
    .select("id, card_authorization_signature_id")
    .eq("studio_id", args.studioId)
    .eq("client_id", args.clientId)
    .eq("stripe_livemode", livemode)
    .eq("status", "active")
    .is("removed_at", null)
    .maybeSingle();

  if (cardErr) {
    return { kind: "authorization_unverified" };
  }
  if (!card) {
    return base;
  }

  const cardPointer = (card.card_authorization_signature_id as string | null) ??
    null;
  if (cardPointer === base.signatureId) {
    return base;
  }

  return {
    kind: "signed_current_but_card_pointer_stale",
    templateId: base.templateId,
    templateVersion: base.templateVersion,
    signatureId: base.signatureId,
    signedAt: base.signedAt,
    cardId: card.id as string,
    cardPointerSignatureId: cardPointer,
  };
}
