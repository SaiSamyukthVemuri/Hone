import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RateLimitResult } from "@/lib/rate-limit/public";
import { closeRequest, syncStudioCampaignBinding } from "./campaign-binding-sync";
import { correctionFor, readCarrierAnswer } from "./carrier-answer";
import { planForHeldNumber, planForNewNumber } from "./number-plan";
import type { CampaignStatusReader, TollfreeInquiryStarter } from "./provider/types";
import type { UsSetupAccess } from "./us-texting-access";
import type { TwilioAccount } from "./twilio-account";
import { verificationForSender } from "./sender-status";
import { startTollFreeVerification, tollFreeFormConfigured, verifiableTollFreeNumber, type TollFreeVerificationRefusal } from "./toll-free-verification";

export type FormAccess = "first" | "correction" | "in_review" | "approved" | "with_hone" | "unreadable";

export function formAccess(state: unknown, phoneNumber: string, now: Date): FormAccess {
  const verification = verificationForSender(state, phoneNumber);
  switch (verification?.status) {
    case undefined:
      return "unreadable";
    case "not_filed":
      return "first";
    case "pending":
      return "in_review";
    case "approved":
      return "approved";
    case "suspended":
      return "with_hone";
    default:
      return correctionFor(verification!.status, readCarrierAnswer(verification!.reason), now).kind === "with_hone" ? "with_hone" : "correction";
  }
}

export type OpenTollFreeForm = { ok: true; sessionId: string; sessionToken: string } | { ok: false; reason: TollFreeVerificationRefusal; changed: boolean };

// Constraint: Twilio's answer is read before every opening, so a request in review is never opened twice.
export async function openTollFreeForm(input: {
  admin: SupabaseClient;
  actor: { role: string; studioId: string };
  sender: { status: string; phone_number: string | null } | null;
  access?: UsSetupAccess;
  starter: TollfreeInquiryStarter | null;
  reader: { provider: CampaignStatusReader; account: TwilioAccount } | null;
  env: Readonly<Record<string, string | undefined>>;
  businessType: unknown;
  approvedCustomerProfileSid: () => Promise<string | null>;
  rateLimit: () => Promise<RateLimitResult>;
}): Promise<OpenTollFreeForm> {
  const { admin, actor, reader } = input;
  const refuse = (reason: TollFreeVerificationRefusal, changed = false): OpenTollFreeForm => ({ ok: false, reason, changed });
  if (actor.role !== "owner") return refuse("not_owner");
  const phone = verifiableTollFreeNumber(input.sender);
  if (!phone) return refuse("no_waiting_number");
  if (!input.starter) return refuse("provisioning_off");
  if (!tollFreeFormConfigured(input.env)) return refuse("not_configured");
  if (!(await input.rateLimit()).allowed) return refuse("rate_limited");

  const currentAccess = async (): Promise<FormAccess> => {
    if (reader) {
      const synced = await syncStudioCampaignBinding({ admin, ...reader, studioId: actor.studioId });
      if (synced.result === "failed" || (synced.result === "skipped" && synced.reason === "unknown_status")) return "unreadable";
    }
    const { data, error } = await admin.rpc("get_live_studio_sms_sender_registration_state", { p_studio_id: actor.studioId });
    return error ? "unreadable" : formAccess(data, phone, new Date());
  };
  const refuseFor = (access: Exclude<FormAccess, "first" | "correction">) => (access === "unreadable" ? refuse("unavailable") : refuse(access, true));

  const access = await currentAccess();
  if (access !== "first" && access !== "correction") return refuseFor(access);
  const correction = access === "correction";
  // Constraint: a first request needs a paid plan; a correction needs what the number's texts need.
  if (input.access && (input.access.studioId !== actor.studioId || input.access.operation !== "correction")) return refuse("not_owner");
  const plan = input.access ? await input.access.recheck(correction ? "correction" : "filing")
    : await (correction ? planForHeldNumber : planForNewNumber)(admin, actor.studioId);
  if (plan !== "ok") return refuse(plan === "no_plan" ? "no_paid_plan" : "plan_unreadable");
  const out = await startTollFreeVerification({
    actor,
    sender: input.sender,
    starter: input.starter,
    env: input.env,
    businessType: input.businessType,
    correction,
    approvedCustomerProfileSid: correction || input.businessType === "business" ? await input.approvedCustomerProfileSid() : null,
  });
  if (out.ok) return out;
  if (out.reason !== "closed_by_twilio") return refuse(out.reason);

  const after = await currentAccess();
  if (after !== "first" && after !== "correction") return refuseFor(after);
  return (await closeRequest({ admin, studioId: actor.studioId })) === "closed" ? refuse("with_hone", true) : refuse("unavailable", true);
}
