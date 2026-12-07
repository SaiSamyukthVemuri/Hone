import { beforeEach, describe, expect, it, vi } from "vitest";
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

describe("START to the studio's number, then verify", () => {
  it("a phone that STOPped the studio gets no code; after START to that number it does", async () => {
    h.keywords = [{ sender: S, last_stop_at: T1, last_start_at: null, stop_stands: true }];
    expect(await startMobileVerification({ entryId: ENTRY, storedPhone: STORED, studioId: STUDIO }, provider)).toEqual({ ok: false, code: "opted_out" });
    expect(starts).toBe(0);
    h.keywords = [{ sender: S, last_stop_at: T1, last_start_at: T2, stop_stands: false }];
    expect(await startMobileVerification({ entryId: ENTRY, storedPhone: STORED, studioId: STUDIO }, provider)).toEqual({ ok: true });
    expect(starts).toBe(1);
  });

  it("a STOP to another studio's number is lifted for this studio by START to this studio's number", async () => {
    h.keywords = [
      { sender: OTHER, last_stop_at: T1, last_start_at: null, stop_stands: true },
      { sender: S, last_stop_at: null, last_start_at: T2, stop_stands: false },
    ];
    expect(await startMobileVerification({ entryId: ENTRY, storedPhone: STORED, studioId: STUDIO }, provider)).toEqual({ ok: true });
  });

  it("START to a different number lifts nothing here", async () => {
    h.keywords = [
      { sender: S, last_stop_at: T1, last_start_at: null, stop_stands: true },
      { sender: OTHER, last_stop_at: null, last_start_at: T2, stop_stands: false },
    ];
    expect(await startMobileVerification({ entryId: ENTRY, storedPhone: STORED, studioId: STUDIO }, provider)).toEqual({ ok: false, code: "opted_out" });
    expect(starts).toBe(0);
  });

  it("with no resolvable studio number, any STOP still refuses the code, START or not", async () => {
    h.keywords = [{ sender: S, last_stop_at: T1, last_start_at: T2, stop_stands: false }];
    for (const senders of [[], null]) {
      h.senders = senders;
      expect(await startMobileVerification({ entryId: ENTRY, storedPhone: STORED, studioId: STUDIO }, provider)).toEqual({ ok: false, code: "opted_out" });
    }
    h.senders = [TEST_STUDIO_SENDER];
    expect(await startMobileVerification({ entryId: ENTRY, storedPhone: STORED }, provider)).toEqual({ ok: false, code: "opted_out" });
    expect(starts).toBe(0);
  });

  it("the shared flow hands the resolved studio to the check, so START then verify works from a link", async () => {
    h.keywords = [{ sender: S, last_stop_at: T1, last_start_at: T2, stop_stands: false }];
    const resolve = async () => ({ entryId: ENTRY, studioId: STUDIO, storedPhone: STORED });
    expect(await runStartMobileVerification({ capability: "c".repeat(64), studioId: STUDIO }, resolve, new Headers(), provider)).toEqual({ ok: true });
    expect(starts).toBe(1);
  });
});
