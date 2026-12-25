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
export type SimulatedSubmission = "complete" | "missing_detail";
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

// Constraint: the made-up reference carries which answer the request will get, so nothing else has to be stored.
const referenceFor = (submission: SimulatedSubmission, phone: string) =>
  `HH${crypto.createHash("sha256").update(`${submission === "complete" ? "verification" : "missing"}:${phone}`).digest("hex").slice(0, 32)}`;

function simulatedCarrier(review: SimulatedReview, submission: SimulatedSubmission): CampaignStatusReader {
  return {
    async readCampaignStatus({ messagingServiceSid }) {
      return { ok: true, campaign: { campaignSid: `QE${messagingServiceSid.slice(2)}`, status: CAMPAIGN_ANSWER[review] } };
    },
    async readTollfreeVerification({ phoneNumber }) {
      const { status, editAllowed, errorCodes } = TOLL_FREE_ANSWER[review];
      return { ok: true, verification: { verificationSid: referenceFor(submission, phoneNumber), status, editAllowed, editExpiration: null, errorCodes: [...errorCodes], numberOwned: true } };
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
  submission?: SimulatedSubmission;
}): Promise<boolean> {
  const { admin, studioId, form, review } = input;
  if (!onSyntheticKappa() || !isSyntheticSender(input.senderPhone)) return false;
  if (form === "number") {
    const owned = await senderAccountFor(admin, { studioId });
    if (!owned.ok) return false;
    return (await syncStudioCampaignBinding({ admin, provider: simulatedCarrier(review, input.submission ?? "complete"), account: owned.account, studioId })).result === "recorded";
  }
  const store = createCustomerProfileStore(admin);
  const profile = await store.read(studioId);
  if (!profile || profile === "error") return false;
  const provider = new FakeSmsProvisioningProvider({ customerProfileStatuses: { [profile.customerProfileSid]: PROFILE_ANSWER[review] } });
  return (await refreshCustomerProfile({ actor: { role: "owner", studioId }, store, provider })).ok;
}

export const SIMULATED_REVIEW_MS = 60_000;
type WaitingRegistration = { phone_number: string; kind: string; status: string; provider_reference: string | null; updated_at: string };

// Constraint: the made-up carrier answers a minute after a request, so no person at Hone presses anything.
export async function answerWaitingReviews(input: { admin: SupabaseClient; studioId: string; senderPhone: string | null; now: Date }): Promise<boolean> {
  const { admin, studioId, senderPhone, now } = input;
  if (!onSyntheticKappa() || !isSyntheticSender(senderPhone)) return false;
  const waited = (since: string) => now.getTime() - Date.parse(since) >= SIMULATED_REVIEW_MS;
  const profile = await createCustomerProfileStore(admin).read(studioId);
  if (profile && profile !== "error" && profile.status === "pending_review" && waited(profile.updatedAt)) {
    return recordSimulatedReview({ admin, studioId, senderPhone, form: "business_profile", review: "Approved" });
  }
  const state = await admin.rpc("get_live_studio_sms_sender_registration_state", { p_studio_id: studioId });
  const registrations = ((state.data as { registrations?: WaitingRegistration[] } | null)?.registrations ?? []);
  const waiting = registrations.find((r) => r.phone_number === senderPhone && r.kind === "toll_free_verification" && r.status === "pending" && r.provider_reference !== null);
  if (state.error || !waiting || !waited(waiting.updated_at)) return false;
  const submission = waiting.provider_reference === referenceFor("missing_detail", senderPhone) ? "missing_detail" : "complete";
  return recordSimulatedReview({ admin, studioId, senderPhone, form: "number", review: submission === "complete" ? "Approved" : "Needs changes", submission });
}
