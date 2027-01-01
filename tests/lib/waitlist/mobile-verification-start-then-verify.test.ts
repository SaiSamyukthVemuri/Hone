import { beforeEach, describe, expect, it, vi } from "vitest";
import { stubEmptyProviderStopHistory } from "@/tests/lib/sms/helpers/twilio-stop-read";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeMobileVerificationProvider } from "@/lib/waitlist/mobile-verification";
import { pagedSource } from "@/tests/lib/sms/helpers/postgrest-pages";
import { permissionRpc, TEST_STUDIO_SENDER } from "@/tests/lib/sms/helpers/permission-facts";

type Keyword = { sender: string | null; last_stop_at: string | null; last_start_at: string | null; stop_stands: boolean };
const h: { keywords: Keyword[]; senders: unknown } = { keywords: [], senders: [TEST_STUDIO_SENDER] };

function fakeAdmin(): SupabaseClient {
  return {
    from: () => pagedSource(() => []).query(),
    rpc(name: string, args?: Record<string, unknown>) {
      if (name === "resolve_approved_studio_sms_sender") return Promise.resolve({ data: h.senders, error: null }) as never;
      if (name === "studio_sms_pause_state") return Promise.resolve({ data: { paused: false }, error: null }) as never;
      const permission = permissionRpc(name, args);
      if (name === "sms_send_permission_facts" && permission) {
        return Promise.resolve({ ...permission, data: { ...(permission.data as object), keywords: h.keywords } }) as never;
      }
      if (permission) return Promise.resolve(permission) as never;
      return pagedSource(() => []).query();
    },
  } as unknown as SupabaseClient;
}

vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeAdmin() }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitMobileVerificationIp: async () => ({ allowed: true }),
  limitMobileVerificationEntry: async () => ({ allowed: true }),
}));

const { startMobileVerification } = await import("@/lib/waitlist/mobile-verification-server");
const { runStartMobileVerification } = await import("@/lib/waitlist/mobile-verification-flow");

const ENTRY = "11111111-1111-4111-8111-111111111111";
const STUDIO = "22222222-2222-4222-8222-222222222222";
const STORED = "604-555-0142";
const S = TEST_STUDIO_SENDER.phone_number;
const OTHER = "+16045550143";
const T1 = "2026-12-01T10:00:00.000Z";
const T2 = "2026-12-02T10:00:00.000Z";
let provider: FakeMobileVerificationProvider;
let starts: number;

beforeEach(() => {
  process.env.HONE_SMS_STUDIO_ALLOWLIST = STUDIO;
  h.keywords = [];
  h.senders = [TEST_STUDIO_SENDER];
  provider = new FakeMobileVerificationProvider();
  starts = 0;
  const real = provider.start.bind(provider);
  provider.start = async (d) => {
    starts += 1;
    return real(d);
  };
});

// Verify stays phone-wide (#1997, owner decision, 11 Dec: STOP and START are per number for texts; Verify and the consent screens keep the
// phone-wide read). A START to the studio's number turns that number's waitlist texts back on by itself (start-reply-waitlist), so a
// phone that ever sent STOP is never sent a Verify code; the texts choice is for a number that never STOPped. OPEN for the owner:
// whether START-then-verify (7 Dec) should send a code after START to the studio's number.
describe("Verify after a STOP (phone-wide)", () => {
  stubEmptyProviderStopHistory();

  it("a phone that STOPped the studio gets no code, before or after START to that number", async () => {
    h.keywords = [{ sender: S, last_stop_at: T1, last_start_at: null, stop_stands: true }];
    expect(await startMobileVerification({ entryId: ENTRY, storedPhone: STORED, studioId: STUDIO }, provider)).toEqual({ ok: false, code: "opted_out" });
    h.keywords = [{ sender: S, last_stop_at: T1, last_start_at: T2, stop_stands: false }];
    expect(await startMobileVerification({ entryId: ENTRY, storedPhone: STORED, studioId: STUDIO }, provider)).toEqual({ ok: false, code: "opted_out" });
    expect(starts).toBe(0);
  });

  it("a STOP to another studio's number also refuses the code", async () => {
    h.keywords = [
      { sender: OTHER, last_stop_at: T1, last_start_at: null, stop_stands: true },
      { sender: S, last_stop_at: null, last_start_at: T2, stop_stands: false },
    ];
    expect(await startMobileVerification({ entryId: ENTRY, storedPhone: STORED, studioId: STUDIO }, provider)).toEqual({ ok: false, code: "opted_out" });
    expect(starts).toBe(0);
  });

  it("a number that never sent STOP gets its code through the shared flow from a link", async () => {
    const resolve = async () => ({ entryId: ENTRY, studioId: STUDIO, storedPhone: STORED });
    expect(await runStartMobileVerification({ capability: "c".repeat(64), studioId: STUDIO }, resolve, new Headers(), provider)).toEqual({ ok: true });
    expect(starts).toBe(1);
  });
});
