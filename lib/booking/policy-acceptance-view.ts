import { formatMoney, parsePaymentCurrency, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";

export const BOOKING_POLICY_ACCEPTANCE_COLUMNS =
  "accepted_at, policy_version, cancellation_policy_text, no_show_policy_text, policy_sha256, fee_terms, typed_name, ip_hash, user_agent_hash";

export type BookingPolicyAcceptanceRow = {
  accepted_at: string;
  policy_version: string | null;
  cancellation_policy_text: string;
  no_show_policy_text: string;
  policy_sha256: string;
  fee_terms: unknown;
  typed_name: string | null;
  ip_hash: string | null;
  user_agent_hash: string | null;
};

export type BookingPolicyAcceptanceView = {
  acceptedAt: string;
  typedName: string | null;
  policyVersion: string | null;
  policySha256: string;
  cancellationText: string;
  noShowText: string;
  feeLines: string[];
  deviceEvidence: boolean;
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);

function amount(mode: unknown, value: unknown, currency: PaymentCurrency | null): string | null {
  const n = int(value);
  if (n === null) return null;
  return mode === "percent" ? `${n / 100}% of the service price` : formatMoney(n, currency);
}

function lateCancelLines(t: Obj, currency: PaymentCurrency | null): string[] {
  if (t.enabled !== true) return ["Late cancellation fee: off"];
  if (t.source === "cancellation_fee_rules") {
    const notice = amount(t.notice_mode, t.notice_value, currency);
    const sameDay = amount(t.same_day_mode, t.same_day_value, currency);
    const hours = int(t.notice_hours);
    const tiers = [
      `cancelled with less than ${hours ?? "?"} hours' notice: ${notice ?? "amount not recorded"}`,
      `cancelled the same day: ${sameDay ?? "amount not recorded"}`,
    ];
    if (t.rules_match_policy === false) {
      return [
        "Late cancellation fee: the fee rules on file did not match the accepted policy, so no late cancellation fee could be charged under them.",
        ...tiers.map((line) => `Not in force: ${line}`),
      ];
    }
    return tiers.map((line) => line.charAt(0).toUpperCase() + line.slice(1));
  }
  const setting = amount(t.mode, t.mode === "percent" ? t.percent_bp : t.cents, currency) ?? "amount not set";
  if (t.source === "studio_setting" || t.in_force === false) {
    return [
      "Late cancellation fee: no cancellation fee rules were set up, so no late cancellation fee could be charged.",
      `Not in force: the earlier studio setting of ${setting}`,
    ];
  }
  return [`Late cancellation fee: ${setting}`];
}

export function feeTermsLines(raw: unknown): string[] {
  const terms = obj(raw);
  if (!terms) return ["Fee terms were not recorded."];
  const currency = parsePaymentCurrency(terms.currency);
  const late = obj(terms.late_cancel);
  const noShow = obj(terms.no_show);
  const lines = late ? lateCancelLines(late, currency) : [];
  if (noShow) {
    lines.push(
      noShow.enabled === true
        ? `No-show fee: ${amount(noShow.mode, noShow.mode === "percent" ? noShow.percent_bp : noShow.cents, currency) ?? "amount not set"}`
        : "No-show fee: off",
    );
  }
  return lines;
}

export function bookingPolicyAcceptanceView(row: BookingPolicyAcceptanceRow): BookingPolicyAcceptanceView {
  return {
    acceptedAt: row.accepted_at,
    typedName: row.typed_name,
    policyVersion: row.policy_version,
    policySha256: row.policy_sha256,
    cancellationText: row.cancellation_policy_text,
    noShowText: row.no_show_policy_text,
    feeLines: feeTermsLines(row.fee_terms),
    deviceEvidence: row.ip_hash !== null || row.user_agent_hash !== null,
  };
}
