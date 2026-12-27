import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { metaAdapter } from "@/lib/conversion/adapters/meta";
import { bookingEventId } from "@/lib/conversion/meta-capi";
import {
  decryptTrackingProviderToken,
  type DecryptResult,
} from "@/lib/conversion/token-crypto";
import type {
  ConversionEvent,
  ConversionProviderAdapter,
  ProviderConfig,
  TrackingProvider,
} from "@/lib/conversion/types";

export type BookingConversionParams = {
  studioId: string;
  appointmentId: string;
  eventTimeUnixSeconds: number;
  consentGranted: boolean;
  email?: string | null;
  eventSourceUrl?: string | null;
  clientIp?: string | null;
  userAgent?: string | null;
};

type Deps = {
  admin?: ReturnType<typeof createAdminClient>;
  adapters?: Partial<Record<TrackingProvider, ConversionProviderAdapter>>;
  decrypt?: (encrypted: string | null | undefined) => DecryptResult;
};

const INTERNAL_EVENT = "booking_confirmed";

export const CONVERSION_ADAPTERS: Partial<Record<TrackingProvider, ConversionProviderAdapter>> = { meta: metaAdapter };

export async function dispatchBookingConversion(
  params: BookingConversionParams,
  deps: Deps = {},
): Promise<void> {
  try {
    if (!params.consentGranted) return;

    const admin = deps.admin ?? createAdminClient();
    const adapters = deps.adapters ?? CONVERSION_ADAPTERS;
    const decrypt = deps.decrypt ?? decryptTrackingProviderToken;

    const { data: rows } = await admin
      .from("studio_tracking_providers")
      .select(
        "provider, enabled, browser_tag_id, encrypted_server_token, conversion_action_id, test_event_code, consent_mode",
      )
      .eq("studio_id", params.studioId)
      .eq("enabled", true);
    if (!rows || rows.length === 0) return;

    const eventId = bookingEventId(params.appointmentId);
    const event: ConversionEvent = {
      name: "booking_confirmed",
      studioId: params.studioId,
      eventId,
      eventTimeUnixSeconds: params.eventTimeUnixSeconds,
      email: params.email ?? null,
      clientIp: params.clientIp ?? null,
      userAgent: params.userAgent ?? null,
      eventSourceUrl: bookingAddress(params.eventSourceUrl),
    };

    for (const row of rows) {
      const config: ProviderConfig = {
        provider: row.provider as TrackingProvider,
        enabled: row.enabled as boolean,
        browserTagId: (row.browser_tag_id as string | null) ?? null,
        conversionActionId: (row.conversion_action_id as string | null) ?? null,
        testEventCode: (row.test_event_code as string | null) ?? null,
        consentMode: (row.consent_mode as string | null) ?? null,
      };
      const adapter = adapters[config.provider];
      if (!adapter) continue;

      const { data: won } = await admin.rpc("claim_conversion_delivery", {
        p_studio_id: params.studioId,
        p_provider: config.provider,
        p_internal_event_name: INTERNAL_EVENT,
        p_event_id: eventId,
      });
      if (won !== true) continue;

      const decrypted = decrypt(
        (row.encrypted_server_token as string | null) ?? null,
      );
      if (!decrypted.ok) {
        await finishDelivery(admin, params.studioId, config.provider, eventId, {
          status: "skipped",
          skipped_reason: `token_${decrypted.reason}`,
        });
        continue;
      }

      const payload = adapter.buildPayload(event, config);
      if (!payload) {
        await finishDelivery(admin, params.studioId, config.provider, eventId, {
          status: "skipped",
          skipped_reason: "no_payload",
        });
        continue;
      }

      const res = await adapter.send(payload, config, { token: decrypted.token });
      if (res.ok) {
        await finishDelivery(admin, params.studioId, config.provider, eventId, {
          status: "sent",
          provider_event_id_redacted: res.providerEventId ?? null,
        });
      } else {
        await finishDelivery(admin, params.studioId, config.provider, eventId, {
          status: "failed",
          last_error_safe: res.errorSafe,
        });
        await recordOpsAlert({
          severity: "warning",
          event: "conversion_delivery_failed",
          message: `Conversion delivery to ${config.provider} failed (${res.errorSafe}).`,
          studioId: params.studioId,
          route: "book/[slug]",
          safeDetails: { provider: config.provider, error_safe: res.errorSafe },
        });
      }
    }
  } catch {
  }
}

// Security: a studio's own page address can name the treatment, so only Hone's booking address leaves.
function bookingAddress(url: string | null | undefined): string | null {
  return url ? `${new URL(url).origin}/book` : null;
}

async function finishDelivery(
  admin: ReturnType<typeof createAdminClient>,
  studioId: string,
  provider: string,
  eventId: string,
  patch: {
    status: "sent" | "failed" | "skipped";
    skipped_reason?: string | null;
    last_error_safe?: string | null;
    provider_event_id_redacted?: string | null;
  },
): Promise<void> {
  try {
    await admin
      .from("conversion_event_deliveries")
      .update({ ...patch, attempted_at: new Date().toISOString() })
      .eq("studio_id", studioId)
      .eq("provider", provider)
      .eq("event_id", eventId);
  } catch {
  }
}
