import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  FakeMobileVerificationProvider,
  FAKE_VERIFICATION_CODE,
} from "@/lib/waitlist/mobile-verification";

const h: {
  rpc: string[];
  tableWrites: string[];
  lookedUp: string[];
  answer: { ok: true; suppressed: boolean } | { ok: false };
} = { rpc: [], tableWrites: [], lookedUp: [], answer: { ok: true, suppressed: true } };

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    async rpc(fn: string) {
      h.rpc.push(fn);
      return { data: "verified", error: null };
    },
    from(table: string) {
      h.tableWrites.push(table);
      throw new Error(`unexpected table access: ${table}`);
    },
  }),
}));

vi.mock("@/lib/sms/phone-suppression-lookup", () => ({
  async lookupPhoneWideSuppression(_admin: unknown, phone: string) {
    h.lookedUp.push(phone);
    return h.answer;
  },
}));

const { startMobileVerification, checkMobileVerification } = await import(
  "@/lib/waitlist/mobile-verification-server"
);

const ENTRY = "11111111-1111-4111-8111-111111111111";
const STUDIO = "22222222-2222-4222-8222-222222222222";
const STORED = "604-555-0142";
let provider: FakeMobileVerificationProvider;
let providerStarts: number;

beforeEach(() => {
  h.rpc = [];
  h.tableWrites = [];
  h.lookedUp = [];
  h.answer = { ok: true, suppressed: true };
  provider = new FakeMobileVerificationProvider();
  providerStarts = 0;
  const realStart = provider.start.bind(provider);
  provider.start = async (destination) => {
    providerStarts += 1;
    return realStart(destination);
  };
});

describe("a phone that sent STOP gets no Verify code", () => {
  it("start asks the phone-wide STOP list and sends nothing to a suppressed phone", async () => {
    expect(await startMobileVerification({ entryId: ENTRY, storedPhone: STORED, studioId: STUDIO }, provider)).toEqual({
      ok: false,
      code: "opted_out",
    });
    expect(h.lookedUp).toEqual(["+16045550142"]);
    expect(providerStarts).toBe(0);
  });

  it("an unreadable STOP list fails closed and sends nothing", async () => {
    h.answer = { ok: false };
    expect(await startMobileVerification({ entryId: ENTRY, storedPhone: STORED, studioId: STUDIO }, provider)).toEqual({
      ok: false,
      code: "unavailable",
    });
    expect(providerStarts).toBe(0);
  });

  it("a phone with no STOP still gets its code", async () => {
    h.answer = { ok: true, suppressed: false };
    expect(await startMobileVerification({ entryId: ENTRY, storedPhone: STORED, studioId: STUDIO }, provider)).toEqual({ ok: true });
    expect(providerStarts).toBe(1);
  });
});

describe("verifying a code does not clear a STOP", () => {
  it("an approved code writes only the verified stamp, never consent or opt-out", async () => {
    h.answer = { ok: true, suppressed: false };
    await startMobileVerification({ entryId: ENTRY, storedPhone: STORED, studioId: STUDIO }, provider);
    h.answer = { ok: true, suppressed: true };
    expect(
      await checkMobileVerification({ entryId: ENTRY, storedPhone: STORED, code: FAKE_VERIFICATION_CODE, studioId: STUDIO }, provider),
    ).toEqual({ ok: true, verified: true });
    expect(h.rpc).toEqual(["mark_waitlist_mobile_verified"]);
    expect(h.tableWrites).toEqual([]);
  });

  it("the verified-stamp command's body never touches consent or opt-out columns", () => {
    const sql = readFileSync(
      path.resolve(__dirname, "../../../supabase/migrations/0203_waitlist_mobile_verification_authority.sql"),
      "utf8",
    );
    const start = sql.indexOf("function public.mark_waitlist_mobile_verified");
    const bodyStart = sql.indexOf("$$", start);
    const body = sql.slice(bodyStart, sql.indexOf("$$;", bodyStart + 2));
    expect(body.length).toBeGreaterThan(100);
    const code = body.replace(/--[^\n]*/g, "");
    expect(code).not.toMatch(/opted_out|opt_out|sms_consent|suppress/i);
  });
});
