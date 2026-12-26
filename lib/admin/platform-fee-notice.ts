import "server-only";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { PLATFORM_FEE_BPS, platformFeeOn } from "@/lib/billing/platform-fee";
import { PLATFORM_FEE_WORDING_VERSION, platformFeeWordingRefused } from "@/lib/billing/platform-fee-copy";
import type { Admin } from "@/lib/commercial/server";
import type { MessageState } from "@/lib/commercial/agreement";
import { getResendTransport } from "@/lib/email/client";
import { studioMessagePayload } from "@/lib/email/send-studio-invitation";
import { buildPlatformFeeNoticeEmail } from "@/lib/email/templates/platform-fee-notice";
import { currentWrongPlace } from "@/lib/email/studio-notices";
import { dbErrorCode } from "@/lib/logging/error-class";

const DAY = 86_400_000;
// Constraint: the database lets the fee start when 30 whole days have passed since the UTC day of the email.
const WAIT_DAYS = 31;
const long = (ms: number) => new Date(ms).toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "long" });
export const feeDayText = (day: string) => long(Date.parse(day + "T00:00:00Z"));
export const earliestFeeDay = (toldOn: string) => long(Date.parse(toldOn + "T00:00:00Z") + WAIT_DAYS * DAY);

export type FeeNoticeStop = "draft" | "fee_off" | "preview" | "not_live" | "no_mail" | "no_owner" | "no_country";
export type FeeNoticeMessage = { id: string; recipient: string; state: MessageState; errorCode: string | null; providerId: string | null };
export type FeeNotice = {
  studioName: string; owners: string[]; earliestDay: string; toldOn: string | null; stop: FeeNoticeStop | null; otherBps: number | null; stoppedBefore: boolean;
  email: { subject: string; html: string; text: string } | null; messages: FeeNoticeMessage[];
};
export type FeeNoticeRead = { state: "not_needed" | "unreadable" } | { state: "ok"; notice: FeeNotice };

async function ownerAddresses(admin: Admin, studioId: string, now: number): Promise<string[]> {
  const { data, error } = await admin.from("practitioners").select("user_id").eq("studio_id", studioId).eq("role", "owner").eq("active", true).not("user_id", "is", null);
  if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
  const logins = await Promise.all((data ?? []).map((row) => admin.auth.admin.getUserById(String(row.user_id))));
  const addresses = logins.map(({ data: login, error: unread }) => {
    if (unread || !login.user) throw new Error("db_error:auth");
    const { email, email_confirmed_at, banned_until } = login.user;
    return email && email_confirmed_at && !(banned_until && Date.parse(banned_until) > now) ? email.toLowerCase() : null;
  });
  return [...new Set(addresses.filter((address) => address !== null))].sort();
}

// Security: the caller has checked the platform admin.
// Constraint: "unreadable" also covers a database without 0669. Then nothing is offered and nothing is sent.
export async function loadFeeNotice(admin: Admin, studioId: string, now = Date.now()): Promise<FeeNoticeRead> {
  try {
    const [took, setting, exemption, studio, place, stops, messages] = await Promise.all([
      admin.rpc("studio_took_card_payment", { p_studio_id: studioId }),
      admin.from("studio_platform_fee_settings").select("enabled, fee_bps, wording_version, owner_told_on").eq("studio_id", studioId).maybeSingle(),
      admin.from("studio_platform_fee_exemptions").select("exempt").eq("studio_id", studioId).order("position", { ascending: false }).limit(1).maybeSingle(),
      admin.from("studios").select("name").eq("id", studioId).maybeSingle(),
      admin.from("studio_payment_jurisdictions").select("payment_currency").eq("studio_id", studioId).maybeSingle(),
      admin.from("studio_platform_fee_stops").select("id").eq("studio_id", studioId).limit(1).maybeSingle(),
      admin.from("hone_studio_messages").select("id, recipient, state, error_code, provider_id").eq("kind", "platform_fee_notice").eq("studio_id", studioId)
        .eq("fee_bps", PLATFORM_FEE_BPS).eq("fee_wording", PLATFORM_FEE_WORDING_VERSION).order("created_at", { ascending: false }).limit(200),
    ]);
    const failed = [took, setting, exemption, studio, place, stops, messages].find((read) => read.error);
    if (failed || !studio.data) throw new Error(`db_error:${dbErrorCode(failed?.error)}`);
    if (took.data !== true || setting.data?.enabled === true || exemption.data?.exempt === true) return { state: "not_needed" };
    const owners = await ownerAddresses(admin, studioId, now);
    const currency = place.data?.payment_currency;
    const known = currency === "usd" || currency === "cad" ? currency : null;
    const stop: FeeNoticeStop | null = platformFeeWordingRefused(PLATFORM_FEE_WORDING_VERSION) ? "draft"
      : !platformFeeOn() ? "fee_off" : currentWrongPlace() ?? (getResendTransport() === null ? "no_mail" : owners.length === 0 ? "no_owner" : known === null ? "no_country" : null);
    const same = setting.data?.fee_bps === PLATFORM_FEE_BPS && setting.data.wording_version === PLATFORM_FEE_WORDING_VERSION;
    const studioName = String(studio.data.name);
    const earliestDay = long(now + WAIT_DAYS * DAY);
    return {
      state: "ok",
      notice: {
        studioName, owners, earliestDay, stop, stoppedBefore: Boolean(stops.data),
        otherBps: setting.data && setting.data.fee_bps !== PLATFORM_FEE_BPS ? Number(setting.data.fee_bps) : null, toldOn: same ? (setting.data?.owner_told_on ?? null) : null,
        email: known && buildPlatformFeeNoticeEmail({ studioName, currency: known, earliestDay, origin: getRequiredAppOrigin() }),
        messages: (messages.data ?? []).filter((row) => row.error_code !== "replaced")
          .map((row) => ({ id: String(row.id), recipient: String(row.recipient), state: row.state as MessageState, errorCode: row.error_code, providerId: row.provider_id })),
      },
    };
  } catch (error) {
    console.error(JSON.stringify({ event: "platform_fee_notice_read_failed", reason: error instanceof Error ? error.message.slice(0, 80) : "unknown", timestamp: new Date().toISOString() }));
    return { state: "unreadable" };
  }
}

export const feeNoticePayloads = (notice: FeeNotice) => (notice.email ? notice.owners.map((to) => studioMessagePayload(to, notice.email!)) : []);
