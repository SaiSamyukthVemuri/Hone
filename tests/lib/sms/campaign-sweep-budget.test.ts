import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CampaignStatusReader } from "@/lib/sms/provider/types";
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
const sync = await import("@/lib/sms/campaign-binding-sync");
const types = await import("@/lib/sms/provider/types");
const read = (f: string) => readFileSync(path.join(process.cwd(), f), "utf8");

const LOCAL_ID = "00000000-0000-4000-8000-000000000001";
const TOLL_FREE_ID = "00000000-0000-4000-8000-000000000002";
const mg = (c: string) => `MG${c.repeat(32)}`;

describe("the campaign sweep's worst case fits the cron's maxDuration", () => {
  it("the route declares the literal maxDuration the budget was derived from", () => {
    expect(read("app/api/cron/sms-campaign-binding-sync/route.ts")).toContain(`export const maxDuration = ${sync.SWEEP_ROUTE_MAX_DURATION_SECONDS};`);
  });
  it("the cut-off leaves room for a toll-free studio's two provider requests, each at its full timeout, plus the database reserve", () => {
    expect(sync.MAX_PROVIDER_REQUESTS_PER_STUDIO).toBe(2);
    expect(
      sync.SWEEP_BUDGET_MS + sync.MAX_PROVIDER_REQUESTS_PER_STUDIO * types.PROVIDER_REQUEST_TIMEOUT_MS + sync.SWEEP_DATABASE_RESERVE_MS,
    ).toBeLessThanOrEqual(sync.SWEEP_ROUTE_MAX_DURATION_SECONDS * 1000);
    expect(sync.SWEEP_ROUTE_MAX_DURATION_SECONDS * 1000 - (sync.SWEEP_BUDGET_MS + 2 * 15_000)).toBeGreaterThanOrEqual(10_000);
  });
  it("the Twilio adapter bounds every request by that same timeout", () => {
    expect(read("lib/sms/provider/twilio-provider.ts")).toMatch(/setTimeout\(\(\) => controller\.abort\(\), PROVIDER_REQUEST_TIMEOUT_MS\)/);
  });
  it("model: a toll-free studio claimed 1 ms before the cut-off, whose two requests both time out, still finishes inside maxDuration with the reserve to spare", async () => {
    let now = 0;
    const order = [LOCAL_ID, TOLL_FREE_ID];
    let next = 0;
    const admin = {
      rpc(fn: string, a: Record<string, unknown> = {}) {
        if (fn === "studio_sms_campaign_sweep_batch") {
          const id = order[next++];
          return Promise.resolve({ data: id ? [{ studio_id: id }] : [], error: null });
        }
        if (fn === "get_live_studio_sms_sender_registration_state") {
          const tollFree = a.p_studio_id === TOLL_FREE_ID;
          return Promise.resolve({
            data: {
              senders: [{ id: `s-${String(a.p_studio_id)}`, status: "active", phone_number: tollFree ? "+18445550123" : "+12125550123", messaging_service_sid: mg(tollFree ? "b" : "a") }],
              registrations: [],
              campaign_bindings: [],
            },
            error: null,
          });
        }
        return Promise.resolve({ data: [{ result: "recorded" }], error: null });
      },
      from: (t: string) => {
        throw new Error(`no direct table read (${t})`);
      },
    } as unknown as SupabaseClient;
    const provider: CampaignStatusReader = {
      async readCampaignStatus() {
        now = sync.SWEEP_BUDGET_MS - 1;
        return { ok: true, campaign: { campaignSid: null, status: null } };
      },
      async readTollfreeVerification() {
        now += sync.MAX_PROVIDER_REQUESTS_PER_STUDIO * types.PROVIDER_REQUEST_TIMEOUT_MS;
        return { ok: true, verification: { verificationSid: null, status: "IN_REVIEW", editAllowed: false, errorCodes: [], numberOwned: true } };
      },
    };
    const out = await sync.syncCampaignBindings({ admin, provider, now: () => now });
    expect(out.checked).toBe(2);
    expect(now + sync.SWEEP_DATABASE_RESERVE_MS).toBeLessThanOrEqual(sync.SWEEP_ROUTE_MAX_DURATION_SECONDS * 1000);
  });
});
