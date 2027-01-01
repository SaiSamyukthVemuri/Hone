import type { SupabaseClient } from "@supabase/supabase-js";
import { vi } from "vitest";
import { SMS_HASH_TEST_ENV } from "@/tests/stubs/sms-hash-test-env";
import { issueSmsConsentRequest, type SendEmail } from "@/lib/sms/consent-request";

export const STUDIO = { id: "22222222-2222-4222-8222-222222222222", name: "Glow Studio" };
export const CLIENT_ID = "33333333-3333-4333-8333-333333333333";
export const REQUESTER = "44444444-4444-4444-8444-444444444444";
export const REVISION = "55555555-5555-4555-8555-555555555555";
export const NOW = new Date("2026-12-06T12:00:00Z");
export const PHONE = "+16045550123";
export const SENDER = "+16045550100";
export const client = (over: Record<string, unknown> = {}) => ({
  sms_consent_at: "2026-02-01T10:00:00Z",
  sms_opted_out_at: null,
  sms_opt_out_source: null,
  id: CLIENT_ID,
  studio_id: STUDIO.id,
  email: "client@example.test",
  phone: "(604) 555-0123",
  archived_at: null,
  ...over,
});
export const requestArgs = { studio: STUDIO, clientId: CLIENT_ID, now: NOW, requesterId: REQUESTER };

export function requestEnvironment() {
  for (const [key, value] of Object.entries(SMS_HASH_TEST_ENV)) vi.stubEnv(key, value);
  vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "x".repeat(48));
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://app.example.test");
  vi.stubEnv("TWILIO_HONE_ACCOUNT_SID", "AC" + "6".repeat(32));
  vi.stubEnv("TWILIO_HONE_AUTH_TOKEN", "7".repeat(32));
  vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "true");
}

type Row = Record<string, unknown>;
export type RequestRows = {
  client: Row | null;
  studio?: typeof STUDIO;
  identityName?: string | null;
  sender?: string;
  legacy?: boolean;
  context?: Row | null;
  scope?: unknown;
  facts?: Row;
  unavailable?: string;
  written?: number;
};

export function fakeAdmin(rows: RequestRows = { client: client() }) {
  const calls: string[] = [];
  const writes: Row[] = [];
  const db = {
    from(table: string) {
      calls.push("from:" + table);
      const filters: Row = {};
      const chain = {
        select: () => chain,
        eq: (c: string, v: unknown) => ((filters[c] = v), chain),
        maybeSingle: async () => {
          const studio = rows.studio ?? STUDIO;
          const c = rows.client;
          if (table === "clients") return { data: c && filters.id === c.id && filters.studio_id === c.studio_id ? c : null, error: null };
          if (table === "studios") return { data: filters.id === studio.id ? studio : null, error: null };
          if (table === "studio_sms_identities") {
            const data = rows.identityName && filters.studio_id === studio.id
              ? { sms_display_name: rows.identityName, sms_help_contact: "help@maple.example" }
              : null;
            return { data, error: null };
          }
          throw new Error("Unexpected table");
        },
      };
      return chain;
    },
    async rpc(fn: string, args: Row) {
      calls.push(fn);
      if (rows.unavailable === fn) return { data: null, error: { code: "PGRST202" } };
      const studio = rows.studio ?? STUDIO;
      const sender = rows.sender ?? SENDER;
      const ok = (data: unknown) => ({ data, error: null });
      if (fn === "sms_help_studio_for_number" && args.p_phone_number === sender) {
        return ok([{ studio_name: studio.name, display_name: rows.identityName, help_contact: rows.identityName ? "help@maple.example" : null }]);
      }
      if (args.p_studio_id !== studio.id) throw new Error("Unexpected studio");
      if (fn === "client_sms_scope") return ok(rows.scope === undefined ? "ordinary" : rows.scope);
      if (fn === "resolve_approved_studio_sms_sender") return ok([{ messaging_service_sid: "MG" + "7".repeat(32), phone_number: sender }]);
      if (fn === "studio_sms_sender_account") {
        return ok([{ studio_id: studio.id, account_owner: rows.legacy ? "legacy" : "hone", account_sid: rows.legacy ? null : "AC" + "5".repeat(32),
          account_state: "active", account_country: rows.legacy ? "CA" : "US" }]);
      }
      if (fn === "shared_texting_state") return ok([{ state: "own_number", by_itself: false }]);
      if (fn === "sms_send_permission_facts") {
        return ok({ phone: args.p_phone, purposes: [], unworded_consent: true, keywords: [], ...rows.facts });
      }
      if (!rows.client || args.p_client_id !== rows.client.id) throw new Error("Unexpected client");
      const context = rows.context === undefined ? { revision: REVISION } : rows.context;
      if (fn === "sms_renewal_context") return ok(context);
      if (fn === "renew_appointment_sms_consent") {
        writes.push(args);
        if (!context || args.p_revision !== context.revision) return ok(0);
        const count = rows.written ?? 2;
        const onePurpose = /^appointment_sms_pilot_v1_[1246]$/.test(String(args.p_wording_version));
        if (count === (onePurpose ? 1 : 2)) rows.context = null;
        return ok(count);
      }
      throw new Error("Unexpected RPC");
    },
  };
  return Object.assign(db as unknown as SupabaseClient, { calls, writes, rows });
}

export async function emailedLink(admin: ReturnType<typeof fakeAdmin>) {
  const emails: Array<Parameters<SendEmail>[0]> = [];
  const result = await issueSmsConsentRequest(admin, {
    ...requestArgs,
    studio: admin.rows.studio ?? STUDIO,
    send: async (message) => (emails.push(message), { ok: true }),
  });
  const token = emails[0]?.text.match(/\/text-consent\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/)?.[1];
  if (!result.ok || !token || emails.length !== 1) throw new Error("Expected one request link");
  return { token, emails };
}
