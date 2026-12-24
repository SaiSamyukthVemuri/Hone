import type { PaymentCurrency, StudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction";

// Constraint: the most Stripe takes in one CAD or USD payment ($999,999.99). The database holds the same limit (0622).
export const SESSION_PAYMENT_AMOUNT_CEILING_CENTS = 99_999_999;
// Constraint: Stripe refuses a CAD or USD card payment under 50 cents.
export const CARD_PAYMENT_MINIMUM_CENTS = 50;

export const SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH = 1000;

export const SESSION_PAYMENT_ADJUSTMENT_REASON_MAX_LENGTH = 200;

export const NO_CARD_ON_FILE_REASON =
  "Client must add a card on file before a session payment can be prepared.";

export type SessionPaymentSessionSummary = {
  id: string;
  modality: string;
  startedAt: string | null;
  endedAt: string | null;
  pricePaidCents: number | null;
};

export type SessionPaymentAppointmentSummary = {
  id: string | null;
  status: string | null;
  startsAt: string | null;
};

export type SessionPaymentClientSummary = {
  id: string;
  name: string;
};

export type SessionPaymentCardSummary = {
  id: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
};

export type SessionPaymentCardAuthorizationSummary = {
  signatureId: string;
  templateVersion: number;
  signedAt: string;
};

export type SessionPaymentExistingAttemptSummary = {
  taxCents?: number | null;
  id: string;
  status: string;
  amountCents: number;
  currency: PaymentCurrency | null;
  createdAt: string;
  stripePaymentIntentId: string | null;
  stripeChargeId: string | null;
  chargedAt: string | null;
  failedAt: string | null;
  failureCode: string | null;
  failureMessageSafe: string | null;
  receiptStatus: string | null;
  receiptSentAt: string | null;
  receiptEmailTo: string | null;
  receiptFailureCode: string | null;
  receiptFailureMessageSafe: string | null;
  refundStatus: string | null;
  stripeRefundStatus: string | null;
  refundAmountCents: number | null;
  refundedAt: string | null;
  stripeRefundId: string | null;
  cumulativeFullRefundVerified: boolean;
  refundFailureCode: string | null;
  refundFailureMessageSafe: string | null;
};

export type SessionPaymentEligibility =
  | {
      eligible: true;
      session: SessionPaymentSessionSummary;
      appointment: SessionPaymentAppointmentSummary;
      client: SessionPaymentClientSummary;
      card: SessionPaymentCardSummary;
      cardAuthorization: SessionPaymentCardAuthorizationSummary;
      stripeAccountId: string;
      stripeCustomerId: string;
      stripePaymentMethodId: string;
      existingAttempts: SessionPaymentExistingAttemptSummary[];
      jurisdiction: StudioPaymentJurisdiction;
    }
  | {
      eligible: false;
      jurisdiction?: StudioPaymentJurisdiction | null;
      blockingReasons: string[];
      session: SessionPaymentSessionSummary | null;
      appointment: SessionPaymentAppointmentSummary | null;
      client: SessionPaymentClientSummary | null;
      card: SessionPaymentCardSummary | null;
      cardAuthorization: SessionPaymentCardAuthorizationSummary | null;
      existingAttempts: SessionPaymentExistingAttemptSummary[];
    };
