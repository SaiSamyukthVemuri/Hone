import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CUSTOMER_ID,
  PROFILE_SID,
  type CustomerProfileProvider,
  type CustomerProfileStatus,
} from "@/lib/sms/provider/types";
import { verifiableTollFreeNumber } from "@/lib/sms/toll-free-verification";

export type StudioCustomerProfile = { updatedAt: string; customerProfileSid: string; customerId: string; status: CustomerProfileStatus };

export type CustomerProfileStore = {
  read(studioId: string): Promise<StudioCustomerProfile | null | "error">;
  record(studioId: string, customerId: string, status: CustomerProfileStatus, expectedUpdatedAt: string | null): Promise<string>;
};

const STATUSES: readonly CustomerProfileStatus[] = ["draft", "pending_review", "in_review", "approved", "rejected"];

export function createCustomerProfileStore(admin: SupabaseClient): CustomerProfileStore {
  return {
    async read(studioId) {
      const { data, error } = await admin
        .from("studio_sms_customer_profiles")
        .select("customer_profile_sid, customer_id, status, updated_at")
        .eq("studio_id", studioId)
        .maybeSingle();
      if (error) return "error";
      if (!data) return null;
      const status = STATUSES.find((s) => s === data.status);
      if (!status || !data.updated_at || !PROFILE_SID.test(data.customer_profile_sid) || !CUSTOMER_ID.test(data.customer_id)) return "error";
      return { updatedAt: data.updated_at, customerProfileSid: data.customer_profile_sid, customerId: data.customer_id, status };
    },
    async record(studioId, customerId, status, expectedUpdatedAt) {
      const { data, error } = await admin.rpc("record_studio_sms_customer_profile", {
        p_studio_id: studioId,
        p_customer_id: customerId,
        p_status: status,
        p_expected_updated_at: expectedUpdatedAt,
      });
      return error || typeof data !== "string" ? "error" : data;
    },
  };
}

export type CustomerProfileRefusal =
  | "not_owner"
  | "no_waiting_number"
  | "provisioning_off"
  | "not_configured"
  | "unavailable"
  | "already_approved"
  | "in_review"
  | "record_failed";

type Env = Readonly<Record<string, string | undefined>>;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function startCustomerProfile(input: {
  actor: { role: string; studioId: string };
  sender: { status: string; phone_number: string | null } | null;
  store: CustomerProfileStore;
  provider: CustomerProfileProvider | null;
  env: Env;
}): Promise<{ ok: true; sessionId: string; sessionToken: string } | { ok: false; reason: CustomerProfileRefusal }> {
  if (input.actor.role !== "owner") return { ok: false, reason: "not_owner" };
  if (!verifiableTollFreeNumber(input.sender)) return { ok: false, reason: "no_waiting_number" };
  if (!input.provider) return { ok: false, reason: "provisioning_off" };
  const primaryProfileSid = input.env.HONE_TWILIO_PRIMARY_PROFILE_SID?.trim() ?? "";
  const notificationEmail = input.env.HONE_SMS_TOLLFREE_NOTIFICATION_EMAIL?.trim() ?? "";
  if (!PROFILE_SID.test(primaryProfileSid) || !EMAIL.test(notificationEmail)) return { ok: false, reason: "not_configured" };
  const existing = await input.store.read(input.actor.studioId);
  if (existing === "error") return { ok: false, reason: "unavailable" };
  if (existing?.status === "approved") return { ok: false, reason: "already_approved" };
  if (existing?.status === "pending_review" || existing?.status === "in_review") return { ok: false, reason: "in_review" };
  const out = await input.provider.startCustomerProfileInquiry({
    primaryProfileSid,
    notificationEmail,
    resumeCustomerId: existing ? existing.customerId : null,
  });
  if (!out.ok) return { ok: false, reason: "unavailable" };
  if (!existing) {
    const written = await input.store.record(input.actor.studioId, out.session.customerId, "draft", null);
    if (written !== "recorded" && written !== "unchanged") return { ok: false, reason: "record_failed" };
  }
  return { ok: true, sessionId: out.session.inquiryId, sessionToken: out.session.sessionToken };
}

export async function refreshCustomerProfile(input: {
  actor: { role: string; studioId: string };
  store: CustomerProfileStore;
  provider: CustomerProfileProvider | null;
}): Promise<{ ok: true; status: CustomerProfileStatus } | { ok: false }> {
  if (input.actor.role !== "owner" || !input.provider) return { ok: false };
  const existing = await input.store.read(input.actor.studioId);
  if (!existing || existing === "error") return { ok: false };
  const read = await input.provider.readCustomerProfile({ customerProfileSid: existing.customerProfileSid });
  if (!read.ok || read.status === null) return { ok: false };
  const written = await input.store.record(input.actor.studioId, existing.customerId, read.status, existing.updatedAt);
  if (written !== "recorded" && written !== "unchanged") return { ok: false };
  return { ok: true, status: read.status };
}

export function approvedProfileSid(profile: StudioCustomerProfile | null | "error"): string | null {
  return profile && profile !== "error" && profile.status === "approved" ? profile.customerProfileSid : null;
}

export function customerProfileMessage(reason: CustomerProfileRefusal): string {
  switch (reason) {
    case "not_owner":
      return "Only studio owners can submit the business profile.";
    case "no_waiting_number":
      return "The business profile is for a studio whose toll-free number is waiting for verification.";
    case "provisioning_off":
    case "not_configured":
      return "The business profile is not available yet. Email reminders still go out as usual.";
    case "unavailable":
    case "record_failed":
      return "The business profile form could not be opened just now. Try again in a few minutes.";
    case "already_approved":
      return "Your business profile is already approved.";
    case "in_review":
      return "Your business profile is being reviewed. This page shows the answer.";
  }
}

export function customerProfileStatusLine(status: CustomerProfileStatus | null): string {
  switch (status) {
    case null:
      return "Not submitted yet.";
    case "draft":
      return "Started, not submitted yet.";
    case "pending_review":
    case "in_review":
      return "Submitted. Twilio is reviewing it.";
    case "approved":
      return "Approved. Your toll-free verification uses it.";
    case "rejected":
      return "Not approved. Open the form to correct what Twilio flagged and submit it again.";
  }
}
