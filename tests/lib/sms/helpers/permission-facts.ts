import { normalizePhoneForSms } from "@/lib/sms/phone";

// Test double for the 0409 / 0410 RPCs, for suites whose subject is something else (accounting, ledger budgets, waitlist delivery).
// Answers as a migrated database would for a studio client with a worded consent for both appointment purposes and no STOP:
//   sms_send_permission_facts -> sendable (with no studio, as the waitlist lookup asks: no purposes, no STOP)
//   record_sms_keyword        -> "recorded" for a STOP, "noop" for a START with nothing standing
//   record_sms_consent        -> one row per purpose
// Returns undefined for any other RPC so the suite's own mock answers it. The verdict itself is pinned in tests/lib/sms/consent-ledger.test.ts
// and against a real database in tests/db/sms-consent-stop-start-ledger.db.test.ts.
export function permissionRpc(fn: string, args?: Record<string, unknown>): { data: unknown; error: null } | undefined {
  if (fn === "sms_send_permission_facts") {
    const phone = normalizePhoneForSms(typeof args?.p_phone === "string" ? args.p_phone : null);
    return {
      data: {
        phone,
        purposes: args?.p_studio_id ? ["appointment_confirmations", "appointment_reminders"] : [],
        unworded_consent: false,
        keywords: [],
      },
      error: null,
    };
  }
  if (fn === "record_sms_keyword") return { data: args?.p_kind === "stop" ? "recorded" : "noop", error: null };
  if (fn === "record_sms_provider_stop") return { data: "recorded", error: null };
  if (fn === "record_sms_consent") return { data: Array.isArray(args?.p_purposes) ? args.p_purposes.length : 0, error: null };
  return undefined;
}
