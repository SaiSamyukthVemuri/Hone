import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { recordOpsAlert } from "@/lib/ops/alerts";

const ROUTE =
  "lib/payment-methods/refresh-card-authorization-pointer:refreshActiveCardAuthorizationPointersForSignature";

export type RefreshCardAuthorizationPointerResult =
  | {
      ok: true;
      rowsUpdated: number;
    }
  | {
      ok: false;
      reason: "database_error";
      message: string;
    };

export async function refreshActiveCardAuthorizationPointersForSignature(args: {
  studioId: string;
  clientId: string;
  signatureId: string;
}): Promise<RefreshCardAuthorizationPointerResult> {
  const admin = createAdminClient();
  const livemode = inferStripeLivemode();

  const { data: candidates, error: selectErr } = await admin
    .from("client_payment_methods")
    .select("id, card_authorization_signature_id")
    .eq("studio_id", args.studioId)
    .eq("client_id", args.clientId)
    .eq("stripe_livemode", livemode)
    .eq("status", "active")
    .is("removed_at", null);

  if (selectErr) {
    await recordOpsAlert({
      severity: "critical",
      event: "card_authorization_pointer_refresh_failed",
      message:
        "Failed to read active card_payment_methods rows when refreshing card_authorization_signature_id pointer. The signature was saved but the pointer was not refreshed. Manual reconciliation required.",
      studioId: args.studioId,
      clientId: args.clientId,
      route: ROUTE,
      safeDetails: {
        signature_id: args.signatureId,
        db_phase: "select_candidates",
        db_code: selectErr.code ?? null,
      },
    });
    return {
      ok: false,
      reason: "database_error",
      message:
        "Your signature was saved, but we could not refresh the card-on-file authorization record. The studio will reconcile this.",
    };
  }

  if (!candidates || candidates.length === 0) {
    return { ok: true, rowsUpdated: 0 };
  }

  const staleIds = candidates
    .filter(
      (c) =>
        (c.card_authorization_signature_id as string | null) !==
        args.signatureId,
    )
    .map((c) => c.id as string);

  if (staleIds.length === 0) {
    return { ok: true, rowsUpdated: 0 };
  }

  const { data: updated, error: updateErr } = await admin
    .from("client_payment_methods")
    .update({ card_authorization_signature_id: args.signatureId })
    .in("id", staleIds)
    .select("id");

  if (updateErr) {
    await recordOpsAlert({
      severity: "critical",
      event: "card_authorization_pointer_refresh_failed",
      message:
        "Failed to write the refreshed card_authorization_signature_id pointer after signature insert. Manual reconciliation required.",
      studioId: args.studioId,
      clientId: args.clientId,
      route: ROUTE,
      safeDetails: {
        signature_id: args.signatureId,
        stale_card_ids: staleIds.join(","),
        db_phase: "update_pointer",
        db_code: updateErr.code ?? null,
      },
    });
    return {
      ok: false,
      reason: "database_error",
      message:
        "Your signature was saved, but we could not refresh the card-on-file authorization record. The studio will reconcile this.",
    };
  }

  return { ok: true, rowsUpdated: updated?.length ?? 0 };
}
