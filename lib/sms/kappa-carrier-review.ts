import "server-only";
import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { syncStudioCampaignBinding } from "./campaign-binding-sync";
import { createCustomerProfileStore, refreshCustomerProfile } from "./customer-profile";
import { isSyntheticSender, onSyntheticKappa } from "./kappa-simulation";
import { FakeSmsProvisioningProvider } from "./provider";
import type { CampaignStatusReader } from "./provider/types";
import { campaignStatusForSender } from "./sender-status";
import { senderAccountFor } from "./sender-account";

export type SimulatedReview = "Pending" | "Needs changes" | "Approved";
export type SimulatedReviewForm = "number" | "business_profile";
export type SimulatedRegistration = "Draft" | SimulatedReview;

const TOLL_FREE_ANSWER = {
  Pending: { status: "PENDING_REVIEW", editAllowed: false, errorCodes: [] },
  "Needs changes": { status: "TWILIO_REJECTED", editAllowed: true, errorCodes: [30498] },
  Approved: { status: "TWILIO_APPROVED", editAllowed: false, errorCodes: [] },
} as const;
const CAMPAIGN_ANSWER = { Pending: "PENDING", "Needs changes": "FAILED", Approved: "VERIFIED" } as const;
const PROFILE_ANSWER = { Pending: "pending_review", "Needs changes": "rejected", Approved: "approved" } as const;

const RECORDED: Record<string, SimulatedRegistration> = {
  pending: "Pending", in_progress: "Pending", unrecognized: "Pending", failed: "Needs changes", suspended: "Needs changes", verified: "Approved",
};

export async function readSimulatedRegistration(admin: SupabaseClient, studioId: string, phone: string | null): Promise<SimulatedRegistration | null> {
  const state = await admin.rpc("get_live_studio_sms_sender_registration_state", { p_studio_id: studioId });
  if (state.error) return null;
  return RECORDED[campaignStatusForSender(state.data, phone) ?? ""] ?? "Draft";
}

function simulatedCarrier(review: SimulatedReview): CampaignStatusReader {
  return {
    async readCampaignStatus({ messagingServiceSid }) {
      return { ok: true, campaign: { campaignSid: `QE${messagingServiceSid.slice(2)}`, status: CAMPAIGN_ANSWER[review] } };
    },
    async readTollfreeVerification({ phoneNumber }) {
      const reference = crypto.createHash("sha256").update(`verification:${phoneNumber}`).digest("hex").slice(0, 32);
      const { status, editAllowed, errorCodes } = TOLL_FREE_ANSWER[review];
      return { ok: true, verification: { verificationSid: `HH${reference}`, status, editAllowed, editExpiration: null, errorCodes: [...errorCodes], numberOwned: true } };
    },
  };
}

// Constraint: the simulated answer takes the live path, so the database still decides whether the number activates.
export async function recordSimulatedReview(input: {
  admin: SupabaseClient;
  studioId: string;
  senderPhone: string | null;
  form: SimulatedReviewForm;
  review: SimulatedReview;
}): Promise<boolean> {
  const { admin, studioId, form, review } = input;
  if (!onSyntheticKappa() || !isSyntheticSender(input.senderPhone)) return false;
  if (form === "number") {
    const owned = await senderAccountFor(admin, { studioId });
    if (!owned.ok) return false;
    return (await syncStudioCampaignBinding({ admin, provider: simulatedCarrier(review), account: owned.account, studioId })).result === "recorded";
  }
  const store = createCustomerProfileStore(admin);
  const profile = await store.read(studioId);
  if (!profile || profile === "error") return false;
  const provider = new FakeSmsProvisioningProvider({ customerProfileStatuses: { [profile.customerProfileSid]: PROFILE_ANSWER[review] } });
  return (await refreshCustomerProfile({ actor: { role: "owner", studioId }, store, provider })).ok;
}
