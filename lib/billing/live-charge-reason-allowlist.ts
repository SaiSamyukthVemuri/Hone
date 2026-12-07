import "server-only";

export const LIVE_MANUAL_FEE_HOLD_MESSAGE =
  "Live charging for this fee type has not been released for this studio.";

const LIVE_ALLOWED_CHARGE_REASONS = new Set<string>(["session_payment"]);

const MANUAL_FEE_CHARGE_REASONS = new Set<string>(["no_show_fee", "late_cancellation_fee"]);
export const LATE_CANCEL_FEE_LIVE_STUDIOS_ENV = "HONE_LATE_CANCEL_FEE_LIVE_STUDIO_IDS";
export const NO_SHOW_FEE_LIVE_STUDIOS_ENV = "HONE_NO_SHOW_FEE_LIVE_STUDIO_IDS";

export const LEGACY_MANUAL_FEE_LIVE_STUDIOS_ENV = "HONE_MANUAL_FEE_LIVE_STUDIO_IDS";

const STUDIO_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseManualFeeLiveStudios(raw: string | undefined | null): ReadonlySet<string> {
  const out = new Set<string>();
  if (typeof raw !== "string") return out;
  for (const token of raw.split(",")) {
    const id = token.trim().toLowerCase();
    if (STUDIO_ID_PATTERN.test(id)) out.add(id);
  }
  return out;
}

function liveStudiosEnvNameFor(chargeReason: string): string | null {
  if (chargeReason === "late_cancellation_fee") return LATE_CANCEL_FEE_LIVE_STUDIOS_ENV;
  if (chargeReason === "no_show_fee") return NO_SHOW_FEE_LIVE_STUDIOS_ENV;
  return null;
}

export function isManualFeeLiveEnabledForStudio(
  chargeReason: string,
  studioId: string | null | undefined,
  rawEnv?: string | undefined | null,
): boolean {
  if (typeof studioId !== "string") return false;
  const name = liveStudiosEnvNameFor(chargeReason);
  if (name === null) return false;
  const raw = rawEnv === undefined ? process.env[name] : rawEnv;
  return parseManualFeeLiveStudios(raw).has(studioId.trim().toLowerCase());
}

export function isChargeReasonAllowedInLive(chargeReason: string, studioId?: string | null): boolean {
  if (chargeReason === "late_cancellation_fee") return true;
  if (LIVE_ALLOWED_CHARGE_REASONS.has(chargeReason)) return true;
  if (!MANUAL_FEE_CHARGE_REASONS.has(chargeReason)) return false;
  return isManualFeeLiveEnabledForStudio(chargeReason, studioId);
}

export function liveChargeReasonBlockMessage(
  chargeReason: string,
  livemode: boolean,
  studioId?: string | null,
): string | null {
  if (!livemode) return null;
  if (isChargeReasonAllowedInLive(chargeReason, studioId)) return null;
  return LIVE_MANUAL_FEE_HOLD_MESSAGE;
}
