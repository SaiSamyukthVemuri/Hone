import { STAFF_BOOKABLE } from "@/lib/booking/staff-services";
import { studioPublishableKeyOk } from "@/lib/stripe/studio-publishable-key";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import {
  bookingCardCollection,
  bookingCardCopy,
  bookingCardPolicyCopy,
  connectBannerCopy,
  currentRuntimeMode,
  deriveConnectCapability,
  derivePortalCardCapability,
  portalCardCopy,
} from "@/lib/payments/payment-status-presenter";
import { PaymentsSettings, type StripeStatusView } from "./PaymentsSettings";
import { PlatformFeeCard } from "./PlatformFeeCard";
import { readPlatformFeeStatus } from "@/lib/billing/platform-fee-acceptance";
import { formatLocalDateLabel, localDateString } from "@/lib/booking/tz";
import { CancellationFeeRulesCard } from "./CancellationFeeRulesCard";
import { buildPolicySnapshot } from "@/lib/booking/policy-acknowledgement";
import { cancellationFeeState, isCancellationFeeRules } from "@/lib/billing/cancellation-fee-rules";
import { FeeAmountsCard } from "./FeeAmountsCard";
import {
  OwnerOnlyNotice,
  SettingsViewHeading,
  STUDIO_WIDE_SCOPE,
} from "@/components/settings/view-heading";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { CountryCurrencyPrompt } from "@/components/settings/country-currency-prompt";
import { currencyLabel } from "@/lib/billing/payment-jurisdiction";
import { countryNotSet } from "@/lib/billing/studio-country";
import { dbErrorCode } from "@/lib/logging/error-class";
import { MANUAL_FEE_STATE_COPY, manualFeeEffectiveState } from "@/lib/billing/manual-fee-studio-setting";

export type PaymentsViewKind = "setup" | "card-on-file" | "fees";

export async function PaymentsView({ view }: { view: PaymentsViewKind }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const bookingCardMessage = bookingCardPolicyCopy(studio) ?? bookingCardCopy(bookingCardCollection());
  if (practitioner.role !== "owner") {
    return (
      <OwnerOnlyNotice>Only the studio owner can manage payments.</OwnerOnlyNotice>
    );
  }

  if (view === "fees") {
    const feeJurisdictionOnly = await getStudioPaymentJurisdiction(studio.id);
    const feeSupabase = await createClient();
    const { data: feeRows, error: feeRowsErr } = await feeSupabase.rpc("get_studio_payment_settings_display", {
      p_studio_id: studio.id,
      p_stripe_livemode: inferStripeLivemode(),
    });
    const feeRow = Array.isArray(feeRows) ? feeRows[0] : feeRows;
    const feeConnect = deriveConnectCapability(
      feeRow
        ? {
            accountStatus: feeRow.account_status ?? null,
            chargesEnabled: feeRow.charges_enabled === true,
            payoutsEnabled: feeRow.payouts_enabled === true,
          }
        : feeRowsErr
          ? undefined
          : null,
    );
    const paymentsReady = feeConnect === "ready" && feeJurisdictionOnly.ok;
    const feeLivemode = inferStripeLivemode();
    const { data: cancellationRules, error: cancellationRulesError } = await feeSupabase.from("studio_cancellation_fee_rules")
      .select("revision, enabled, notice_hours, notice_mode, notice_value, same_day_mode, same_day_value, policy_snapshot_hash")
      .eq("studio_id", studio.id).maybeSingle();
    const cancellationPolicyHash = buildPolicySnapshot({ cancellationPolicyText: studio.cancellation_policy_text, noShowPolicyText: studio.no_show_policy_text }).policySnapshotHash;
    const noShowState = manualFeeEffectiveState({
      chargeReason: "no_show_fee",
      settingRow: studio,
      paymentsReady,
      livemode: feeLivemode,
      studioId: studio.id,
    });
    return (
      <section className="flex flex-col gap-8">
        <SettingsViewHeading
          title="Cancellation & no-show fees"
          scope={STUDIO_WIDE_SCOPE}
        >
          Choose a fixed amount or a percentage for each fee. Money is not
          charged here.
        </SettingsViewHeading>
        <CancellationFeeRulesCard
          key={studio.id}
          initial={isCancellationFeeRules(cancellationRules) ? cancellationRules : null}
          policyText={studio.cancellation_policy_text ?? ""}
          policyHash={cancellationPolicyHash}
          currency={feeJurisdictionOnly.ok ? currencyLabel(feeJurisdictionOnly.jurisdiction.currency) : null}
          status={cancellationRulesError ? "Cancellation fee settings could not be checked." : cancellationFeeState(cancellationRules, cancellationPolicyHash, paymentsReady)}
          available={!cancellationRulesError}
        />
        <FeeAmountsCard
          hideLateCancel
          initialLateCancelCents={studio.late_cancel_fee_cents}
          initialNoShowCents={studio.no_show_fee_cents}
          lateCancel={{
            enabled: studio.late_cancel_fee_enabled === true,
            mode: studio.late_cancel_fee_mode === "percent" ? "percent" : "fixed",
            percentBp: studio.late_cancel_fee_percent_bp ?? null,
            status: { saved: "Saved as off", effective: "Configure cancellation rules above" },
          }}
          noShow={{
            enabled: studio.no_show_fee_enabled === true,
            mode: studio.no_show_fee_mode === "percent" ? "percent" : "fixed",
            percentBp: studio.no_show_fee_percent_bp ?? null,
            status: MANUAL_FEE_STATE_COPY[noShowState],
          }}
          currencyLabel={
            feeJurisdictionOnly.ok
              ? currencyLabel(feeJurisdictionOnly.jurisdiction.currency)
              : null
          }
        />
      </section>
    );
  }

  const supabase = await createClient();
  const { data: rows, error } = await supabase.rpc(
    "get_studio_payment_settings_display",
    { p_studio_id: studio.id, p_stripe_livemode: inferStripeLivemode() },
  );
  if (error) {
    console.error(
      JSON.stringify({
        event: "get_studio_payment_settings_display_failed",
        code: dbErrorCode(error),
        studioId: studio.id,
        timestamp: new Date().toISOString(),
      }),
    );
  }
  const row = Array.isArray(rows) ? rows[0] : rows;

  const status: StripeStatusView = {
    accountStatus: mapAccountStatus(row?.account_status ?? null),
    chargesEnabled: row?.charges_enabled === true,
    payoutsEnabled: row?.payouts_enabled === true,
    onboardingCompletedAt: row?.onboarding_completed_at ?? null,
    livemode: typeof row?.livemode === "boolean" ? row.livemode : null,
  };

  const { count: paidServiceCountRaw } = await supabase
    .from("services")
    .select("id", { count: "exact", head: true })
    .eq("studio_id", studio.id)
    .or(STAFF_BOOKABLE)
    .gt("price_cents", 0);
  const paidServiceCount = paidServiceCountRaw ?? 0;

  const hasCancellationPolicy =
    (studio.cancellation_policy_text ?? "").trim().length > 0;
  const hasNoShowPolicy = (studio.no_show_policy_text ?? "").trim().length > 0;

  const runtimeMode = currentRuntimeMode();
  const connect = deriveConnectCapability(
    row
      ? {
          accountStatus: row.account_status ?? null,
          chargesEnabled: row.charges_enabled === true,
          payoutsEnabled: row.payouts_enabled === true,
        }
      : error
        ? undefined
        : null,
  );
  const { data: authTemplate, error: authTemplateErr } = await supabase
    .from("consent_form_templates")
    .select("id")
    .eq("studio_id", studio.id)
    .eq("form_type", "card_authorization")
    .eq("status", "active")
    .eq("is_live", true)
    .limit(1)
    .maybeSingle();
  const portalCard = authTemplateErr
    ? "unknown"
    : derivePortalCardCapability({
        connect,
        hasActiveAuthorizationTemplate: authTemplate != null,
        publishableKeyOk: await studioPublishableKeyOk(studio.id),
      });
  const banner = connectBannerCopy(runtimeMode, connect);
  const setupJurisdiction = view === "setup" ? await getStudioPaymentJurisdiction(studio.id) : null;
  const countryMissing = countryNotSet(setupJurisdiction);
  const platformFee = view === "setup" ? await readPlatformFeeStatus(studio.id) : { kind: "hidden" as const };

  return (
    <section className="flex flex-col gap-8">
      {view === "setup" ? (
        <SettingsViewHeading title="Payment setup" scope={STUDIO_WIDE_SCOPE}>
          Connect this studio to Stripe to accept payments.{" "}
          {bookingCardMessage}
        </SettingsViewHeading>
      ) : (
        <SettingsViewHeading
          title="Card-on-file readiness"
          scope={STUDIO_WIDE_SCOPE}
        />
      )}
      {countryMissing && (
        <CountryCurrencyPrompt>Set your studio&apos;s country and currency before you connect Stripe.</CountryCurrencyPrompt>
      )}
      {platformFee.kind === "hidden" ? null : (
        <PlatformFeeCard
          state={platformFee.kind === "accepted"
            ? { kind: "accepted", currency: platformFee.currency, required: platformFee.required, enabled: platformFee.enabled, acceptedOn: formatLocalDateLabel(localDateString(new Date(platformFee.acceptedAt), studio.timezone)) }
            : platformFee}
        />
      )}
      <PaymentsSettings
        bookingCollection={studio.booking_all_card_mode != null || (studio.booking_steps_v6_enabled === true && (studio.booking_card_policy === "required" || studio.booking_card_policy === "optional"))}
        view={view}
        status={status}
        runtimeMode={runtimeMode}
        banner={banner}
        portalCardMessage={portalCardCopy(portalCard)}
        bookingCardMessage={bookingCardMessage}
        paidServiceCount={paidServiceCount}
        hasCancellationPolicy={hasCancellationPolicy}
        hasNoShowPolicy={hasNoShowPolicy}
      />
    </section>
  );
}

function mapAccountStatus(
  raw: string | null,
): StripeStatusView["accountStatus"] {
  if (raw === "pending") return "pending";
  if (raw === "restricted") return "restricted";
  if (raw === "enabled") return "enabled";
  if (raw === "rejected") return "rejected";
  return "not_connected";
}
