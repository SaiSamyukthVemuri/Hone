import "server-only";
import { inferStripeLivemode } from "@/lib/stripe/server";
import type { Studio } from "@/lib/types/database";

export type RuntimeMode = "test" | "live";

export function currentRuntimeMode(): RuntimeMode {
  return inferStripeLivemode() ? "live" : "test";
}

export type ConnectCapability =
  | "not_connected"
  | "onboarding_started"
  | "charges_disabled"
  | "charges_enabled_payouts_pending"
  | "ready"
  | "unknown";

export type ConnectStatusInput = {
  accountStatus: string | null;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
} | null;

export function deriveConnectCapability(
  input: ConnectStatusInput | undefined,
): ConnectCapability {
  if (input === undefined) return "unknown";
  if (input === null) return "not_connected";
  const status = input.accountStatus;
  if (status === null) return "not_connected";
  if (input.chargesEnabled && input.payoutsEnabled && status === "enabled") {
    return "ready";
  }
  if (input.chargesEnabled && !input.payoutsEnabled) {
    return "charges_enabled_payouts_pending";
  }
  if (status === "rejected") return "charges_disabled";
  if (status === "enabled" && !input.chargesEnabled) return "charges_disabled";
  return "onboarding_started";
}

export function connectBannerCopy(
  mode: RuntimeMode,
  capability: ConnectCapability,
): { tone: "ready" | "warning" | "info"; headline: string; detail: string } {
  if (capability === "charges_enabled_payouts_pending") {
    return {
      tone: "warning",
      headline: "Payouts are not ready",
      detail:
        "Charges may be enabled, but payouts are not ready. Finish payout setup before charging clients.",
    };
  }
  if (capability === "ready") {
    return mode === "live"
      ? {
          tone: "ready",
          headline: "Live payments are ready.",
          detail:
            "This studio can accept live payments through Hone after a client saves an authorized card on file.",
        }
      : {
          tone: "ready",
          headline: "Test payment setup is ready.",
          detail:
            "You can test payment setup without moving real money. Test mode charges no real cards.",
        };
  }
  if (capability === "unknown") {
    return {
      tone: "info",
      headline: "Payment status could not be loaded",
      detail: "Refresh the page or use Refresh Stripe status below.",
    };
  }
  const stage =
    capability === "not_connected"
      ? "This studio is not connected to Stripe yet."
      : capability === "onboarding_started"
        ? "Stripe onboarding is not finished yet."
        : "Stripe has not enabled charges for this account.";
  return {
    tone: "info",
    headline:
      mode === "live"
        ? "Live payments are not set up yet"
        : "Test mode: payment setup is not finished",
    detail: `${stage} Clients are not charged until setup is complete and a card is authorized.`,
  };
}

export type PortalCardCapability =
  | "needs_connect"
  | "needs_authorization_template"
  | "needs_publishable_key"
  | "available"
  | "unknown";

export function derivePortalCardCapability(args: {
  connect: ConnectCapability;
  hasActiveAuthorizationTemplate: boolean;
  publishableKeyOk: boolean;
}): PortalCardCapability {
  if (args.connect === "unknown") return "unknown";
  const connectOk =
    args.connect === "ready" ||
    args.connect === "charges_enabled_payouts_pending";
  if (!connectOk) return "needs_connect";
  if (!args.hasActiveAuthorizationTemplate) {
    return "needs_authorization_template";
  }
  if (!args.publishableKeyOk) return "needs_publishable_key";
  return "available";
}

export function portalCardCopy(capability: PortalCardCapability): string {
  switch (capability) {
    case "available":
      return "Portal card-on-file is available. Clients can sign the card authorization and save a card in the client portal.";
    case "needs_connect":
      return "Portal card-on-file is not available yet: finish Stripe Connect onboarding first.";
    case "needs_authorization_template":
      return "Portal card-on-file is not available yet: activate a card authorization consent template in Settings → Consent forms.";
    case "needs_publishable_key":
      return "Portal card-on-file is not available yet: the Stripe publishable key is not configured for this environment.";
    case "unknown":
      return "Portal card-on-file status could not be determined.";
  }
}

export type BookingCardCollection = "off" | "on";

export function bookingCardCollection(): BookingCardCollection {
  return "off";
}

export function bookingCardCopy(state: BookingCardCollection): string {
  return state === "off"
    ? "Booking-time card collection is off. Clients can still book without entering a card."
    : "Booking-time card collection is on.";
}

export function bookingCardPolicyCopy(
  studio: Pick<Studio, "booking_all_card_mode" | "booking_steps_v6_enabled" | "booking_card_policy">,
): string | null {
  if (studio.booking_all_card_mode != null) {
    return "Every new booking requires an authorized card, including free consultations and staff bookings.";
  }
  if (!studio.booking_steps_v6_enabled) return null;
  if (studio.booking_card_policy === "required") {
    return "First visits require an authorized card, including free consultations.";
  }
  return studio.booking_card_policy === "optional"
    ? "Clients can choose whether to save a card during their first booking."
    : null;
}

export type ManualFeeCapability = "not_configured" | "configured_but_hold";

export function deriveManualFeeCapability(args: {
  lateCancelFeeCents: number | null;
  noShowFeeCents: number | null;
}): ManualFeeCapability {
  const configured =
    (args.lateCancelFeeCents ?? 0) > 0 || (args.noShowFeeCents ?? 0) > 0;
  return configured ? "configured_but_hold" : "not_configured";
}

export function manualFeeCopy(capability: ManualFeeCapability): string {
  return capability === "configured_but_hold"
    ? "Manual fee amounts are configured. Fees are never charged automatically. A practitioner runs each fee explicitly, and only against a saved, authorized card."
    : "Manual fee amounts are not configured. Setting an amount is configuration only; saving it does not charge anyone.";
}

export type PaymentRecordBadge = "Live" | "Test" | "Unknown";

export function modeBadgeForRow(
  rowLivemode: boolean | null | undefined,
): PaymentRecordBadge {
  if (rowLivemode === true) return "Live";
  if (rowLivemode === false) return "Test";
  return "Unknown";
}
