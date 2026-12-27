import { afterEach, describe, expect, it, vi } from "vitest";
import { CONVERSION_ADAPTERS, dispatchBookingConversion } from "@/lib/conversion/dispatch";
import { TRACKING_PROVIDERS, type ConversionEvent, type ConversionProviderAdapter } from "@/lib/conversion/types";

vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => {} }));

const TREATMENT = /electrolysis|laser|consultation|thermolysis|service|modality|category|custom_data/i;
const TYPES = ["electrolysis", "laser", "consultation", "Brazilian Electrolysis"];

function admin(provider: string) {
  const row = { provider, enabled: true, browser_tag_id: "PX", encrypted_server_token: "x", conversion_action_id: null, test_event_code: null, consent_mode: "explicit" };
  const chain: Record<string, unknown> = {
    select: () => chain,
    update: () => chain,
    eq: () => chain,
    then: (done: (value: unknown) => unknown) => Promise.resolve({ data: [row], error: null }).then(done),
  };
  return { from: () => chain, rpc: async () => ({ data: true, error: null }) } as never;
}

// A caller that still hands over the treatment, in a field and in the studio's own page address.
const booking = (type: string) => ({
  studioId: "studio_A",
  appointmentId: "appt_1",
  eventTimeUnixSeconds: 1_780_000_000,
  consentGranted: true,
  email: "jane@example.com",
  serviceModality: type,
  serviceCategory: type,
  eventSourceUrl: "https://hone.care/book/synthetic-laser-electrolysis?service=consultation#laser",
});
const decrypt = () => ({ ok: true as const, token: "T" });

afterEach(() => vi.unstubAllGlobals());

describe("no treatment type leaves with a booking conversion", () => {
  it.each(TRACKING_PROVIDERS)("an adapter for %s is never given one", async (provider) => {
    for (const type of TYPES) {
      const given: ConversionEvent[] = [];
      const adapter: ConversionProviderAdapter = {
        provider,
        buildPayload: (event) => {
          given.push(event);
          return { provider, eventId: event.eventId, body: {} };
        },
        send: async () => ({ ok: true }),
      };
      await dispatchBookingConversion(booking(type), { admin: admin(provider), adapters: { [provider]: adapter }, decrypt });
      expect(given).toHaveLength(1);
      expect(JSON.stringify(given[0])).not.toMatch(TREATMENT);
    }
  });

  it.each(Object.keys(CONVERSION_ADAPTERS))("the request that the real %s adapter sends has none", async (provider) => {
    for (const type of TYPES) {
      const sent = vi.fn(async (_url: unknown, _init?: RequestInit) => ({ ok: true, status: 200 }) as Response);
      vi.stubGlobal("fetch", sent);
      await dispatchBookingConversion(booking(type), { admin: admin(provider), decrypt });
      expect(sent).toHaveBeenCalledTimes(1);
      const [url, init] = sent.mock.calls[0];
      expect(`${String(url)} ${String(init?.body)}`).not.toMatch(TREATMENT);
      expect(String(init?.body)).toContain("https://hone.care/book");
    }
  });
});
