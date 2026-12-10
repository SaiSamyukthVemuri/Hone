import "server-only";
import type {
  ConversionEvent,
  ConversionProviderAdapter,
  DeliveryRecord,
  MarketingConsent,
  ProviderConfig,
} from "@/lib/conversion/types";

export type DeliverContext = {
  configs: ProviderConfig[];
  consent: MarketingConsent;
  adapters: Partial<Record<string, ConversionProviderAdapter>>;
  delivered?: Set<string>;
  onRecord?: (record: DeliveryRecord) => void;
};

function deliveryKey(eventId: string, provider: string): string {
  return `${eventId}:${provider}`;
}

async function deliverWithAdapter(
  adapter: ConversionProviderAdapter,
  event: ConversionEvent,
  config: ProviderConfig,
  ctx: DeliverContext,
  record: DeliveryRecord,
): Promise<void> {
  let payload = null as ReturnType<typeof adapter.buildPayload>;
  try {
    payload = adapter.buildPayload(event, config);
  } catch {
    payload = null;
  }
  if (!payload) {
    record.skippedReason = "no_payload_for_event";
    return;
  }
  try {
    const res = await adapter.send(payload, config);
    if (res.ok) {
      record.status = "sent";
      record.providerEventId = res.providerEventId ?? null;
      ctx.delivered?.add(deliveryKey(event.eventId, config.provider));
    } else {
      record.status = "failed";
      record.lastErrorSafe = res.errorSafe;
    }
  } catch {
    record.status = "failed";
    record.lastErrorSafe = "adapter_threw";
  }
}

export async function deliverConversionEvent(
  event: ConversionEvent,
  ctx: DeliverContext,
): Promise<DeliveryRecord[]> {
  const out: DeliveryRecord[] = [];

  for (const config of ctx.configs) {
    const record: DeliveryRecord = {
      studioId: event.studioId,
      provider: config.provider,
      internalEventName: event.name,
      eventId: event.eventId,
      status: "skipped",
    };

    if (!config.enabled) {
      record.skippedReason = "provider_disabled";
    } else if (!ctx.consent.granted) {
      record.skippedReason = "marketing_consent_absent";
    } else if (ctx.delivered?.has(deliveryKey(event.eventId, config.provider))) {
      record.skippedReason = "already_delivered";
    } else {
      const adapter = ctx.adapters[config.provider];
      if (!adapter) {
        record.skippedReason = "adapter_not_available";
      } else {
        await deliverWithAdapter(adapter, event, config, ctx, record);
      }
    }

    out.push(record);
    ctx.onRecord?.(record);
  }

  return out;
}
