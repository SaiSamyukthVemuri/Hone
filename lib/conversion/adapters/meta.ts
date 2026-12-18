import "server-only";
import {
  normalizeEmailForMeta,
  normalizePhoneForMeta,
  safeServiceCategory,
  sha256Hex,
  buildCapiRequestBody,
  type MetaScheduleEvent,
} from "@/lib/conversion/meta-capi";
import type {
  ConversionEvent,
  ConversionProviderAdapter,
  ProviderConfig,
  ProviderPayload,
  SendContext,
  SendResult,
} from "@/lib/conversion/types";

const META_GRAPH_VERSION = "v21.0";
const DEFAULT_TIMEOUT_MS = 12_000;

export const metaAdapter: ConversionProviderAdapter = {
  provider: "meta",

  buildPayload(
    event: ConversionEvent,
    config: ProviderConfig,
  ): ProviderPayload | null {
    if (event.name !== "booking_confirmed") return null;
    if (!config.enabled || !config.browserTagId) return null;

    const user_data: MetaScheduleEvent["user_data"] = {};
    const em = normalizeEmailForMeta(event.email);
    if (em) user_data.em = [sha256Hex(em)];
    const ph = normalizePhoneForMeta(event.phone);
    if (ph) user_data.ph = [sha256Hex(ph)];
    if (event.clientIp) user_data.client_ip_address = event.clientIp;
    if (event.userAgent) user_data.client_user_agent = event.userAgent;

    const metaEvent: MetaScheduleEvent = {
      event_name: "Schedule",
      event_time: event.eventTimeUnixSeconds,
      event_id: event.eventId,
      action_source: "website",
      user_data,
    };
    if (event.eventSourceUrl) metaEvent.event_source_url = event.eventSourceUrl;
    if (event.serviceCategory != null) {
      metaEvent.custom_data = {
        service_category: safeServiceCategory(event.serviceCategory),
      };
    }

    return {
      provider: "meta",
      eventId: event.eventId,
      body: buildCapiRequestBody([metaEvent], config.testEventCode),
    };
  },

  async send(
    payload: ProviderPayload,
    config: ProviderConfig,
    ctx?: SendContext,
  ): Promise<SendResult> {
    const token = ctx?.token;
    if (!token) return { ok: false, retryable: false, errorSafe: "missing_token" };
    const pixelId = config.browserTagId;
    if (!pixelId) return { ok: false, retryable: false, errorSafe: "missing_pixel_id" };

    const url = `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(pixelId)}/events`;
    const body = { ...(payload.body as Record<string, unknown>), access_token: token };

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      ctx?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (res.ok) {
        return { ok: true, providerEventId: null };
      }
      const retryable = res.status === 429 || res.status >= 500;
      return { ok: false, retryable, errorSafe: `meta_http_${res.status}` };
    } catch {
      return { ok: false, retryable: true, errorSafe: "meta_network_or_timeout" };
    } finally {
      clearTimeout(timer);
    }
  },
};
