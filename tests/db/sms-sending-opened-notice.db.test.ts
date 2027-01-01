import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
const route = vi.hoisted(() => ({ open: false }));
vi.mock("@/lib/sms/studio-sender", () => ({
  resolveStudioSmsSender: async () => (route.open ? { ok: true, source: "studio", account: "us" } : { ok: false, reason: "no_active_sender", usSendingClosed: true }),
}));
import type { SupabaseClient } from "@supabase/supabase-js";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { notifySendingOpened, notifyTextingReady, notifyVerificationNews } from "@/lib/sms/texting-ready-notice";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { adminQuery, closePool, seedStudio } from "./helpers/harness";
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};

// The real table, its unique key and the service role's own rights: a studio approved early is told once that sending opened.
const sender = randomUUID();
let admin: SupabaseClient;
let studioId: string;
beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", E2E_SUPABASE_URL);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", E2E_SERVICE_ROLE_KEY);
  admin = createAdminClient();
  studioId = (await seedStudio("sms-sending-opened")).studioId;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await closePool();
});
const titles = async () => (await adminQuery(`select title from public.practitioner_notifications where studio_id = $1 order by created_at`, [studioId])).rows.map((r) => r.title);
const daily = () => notifySendingOpened({ admin, studioId, senderId: sender });

it("nothing while closed, one notice once open, also when two runs meet", async () => {
  const decisionId = `${sender}:2026-12-24T00:00:00.123456+00:00`;
  expect(await notifyTextingReady({ admin, studioId, approvalId: decisionId })).toBe("not_sending_yet");
  await notifyVerificationNews({ admin, studioId, decisionId, news: { kind: "approved_not_sending" } });
  expect(await daily()).toEqual({ readError: null });
  expect(await titles()).toEqual(["Your number is approved"]);
  route.open = true;
  expect(await Promise.all([daily(), daily()])).toEqual([{ readError: null }, { readError: null }]);
  await daily();
  expect(await titles()).toEqual(["Your number is approved", "Texting is ready"]);
});
