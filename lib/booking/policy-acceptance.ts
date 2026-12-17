import "server-only";
import { hashFingerprint } from "@/lib/portal/tokens";

export type BookingPolicyAcceptanceArgs = {
  p_policy_hash: string | null;
  p_typed_name: string | null;
  p_ip_hash: string | null;
  p_user_agent_hash: string | null;
};

const SHA256_HEX = /^[0-9a-f]{64}$/;

function clientIp(h: Headers): string | null {
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || h.get("x-real-ip")?.trim() || null;
}

// The hash is sent only when the client ticked the policy box. Without it, the database refuses a booking at a
// studio that has a policy, so nothing is ever accepted on a client's behalf.
export function bookingPolicyAcceptance(formData: FormData, hdrs: Headers): BookingPolicyAcceptanceArgs {
  const shown = formData.get("policy_hash");
  const hash =
    formData.get("policy_accepted") === "true" && typeof shown === "string" && SHA256_HEX.test(shown) ? shown : null;
  if (!hash) return { p_policy_hash: null, p_typed_name: null, p_ip_hash: null, p_user_agent_hash: null };
  const typedName = (formData.get("signature_name") ?? "").toString().trim().slice(0, 200);
  return {
    p_policy_hash: hash,
    p_typed_name: typedName || null,
    p_ip_hash: hashFingerprint(clientIp(hdrs)),
    p_user_agent_hash: hashFingerprint(hdrs.get("user-agent")),
  };
}
