import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ACCOUNT_SID } from "./provider/types";
import type { SubaccountProvider } from "./provider/twilio-subaccounts";
import type { TwilioAccount } from "./twilio-account";

export type StudioSubaccount = { ok: true; account: Extract<TwilioAccount, { owner: "hone" }> } | { ok: false; reason: "busy" | "stopped" | "unavailable" | "country_not_confirmed" };

async function tellOperator(studioId: string, why: "two_with_one_reference" | "belongs_to_another_studio"): Promise<void> {
  const { recordOpsAlert } = await import("@/lib/ops/alerts");
  await recordOpsAlert({
    severity: "critical",
    event: "sms_studio_subaccount_unclear",
    message: "A studio's own Twilio account could not be told apart from another one, so its texting setup stopped before anything was bought.",
    studioId,
    route: "lib/sms/studio-subaccount",
    safeDetails: { why },
  });
}

// Constraint: look, make only when there is none, then save; the next press repairs a crash in between.
export async function ensureStudioSubaccount(input: { admin: SupabaseClient; provider: SubaccountProvider; studioId: string; authorize?: () => Promise<boolean> }): Promise<StudioSubaccount> {
  const { admin, provider, studioId } = input;
  const lease = randomUUID();
  const { data, error } = await admin.rpc("begin_studio_twilio_account", { p_studio_id: studioId, p_lease_token: lease });
  const begun = (Array.isArray(data) ? data[0] : null) as { result?: unknown; reference?: unknown; account_sid?: unknown } | null;
  if (error || !begun) return { ok: false, reason: "unavailable" };
  if (begun.result === "active") {
    return typeof begun.account_sid === "string" && ACCOUNT_SID.test(begun.account_sid)
      ? { ok: true, account: { owner: "hone", accountSid: begun.account_sid } }
      : { ok: false, reason: "unavailable" };
  }
  if (begun.result === "busy") return { ok: false, reason: "busy" };
  if (begun.result === "suspended" || begun.result === "closed") return { ok: false, reason: "stopped" };
  if (begun.result === "no_country") return { ok: false, reason: "country_not_confirmed" };
  if (begun.result !== "make" || typeof begun.reference !== "string") return { ok: false, reason: "unavailable" };

  if (input.authorize && !(await input.authorize())) return { ok: false, reason: "unavailable" };
  const found = await provider.findByReference(begun.reference);
  if (!found.ok) return { ok: false, reason: "unavailable" };
  if (found.accountSids.length > 1) {
    await tellOperator(studioId, "two_with_one_reference");
    return { ok: false, reason: "stopped" };
  }
  // Security: recheck after lookup, then record any created account even if permission changes.
  if (!found.accountSids.length && input.authorize && !(await input.authorize())) return { ok: false, reason: "unavailable" };
  const made = found.accountSids.length === 1 ? { ok: true as const, accountSid: found.accountSids[0]! } : await provider.create(begun.reference);
  if (!made.ok) return { ok: false, reason: "unavailable" };
  const saved = await admin.rpc("save_studio_twilio_account", { p_studio_id: studioId, p_lease_token: lease, p_account_sid: made.accountSid });
  if (saved.error || saved.data === "lease_lost") return { ok: false, reason: saved.error ? "unavailable" : "busy" };
  if (saved.data !== "saved") {
    await tellOperator(studioId, "belongs_to_another_studio");
    return { ok: false, reason: "stopped" };
  }
  return { ok: true, account: { owner: "hone", accountSid: made.accountSid } };
}
