import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
vi.mock("server-only", () => ({}));
import {
  SMS_SHORT_ID_LENGTH,
  isSmsShortId,
  newSmsShortId,
  openSmsShortLink,
  resolveSmsShortLink,
  sealSmsShortLink,
  shortenSmsLink,
  smsShortIdHash,
} from "@/lib/sms/short-links";

const ORIGIN = "https://hone.care";
const MANAGE_PATH = `/manage/${"e".repeat(114)}.${"s".repeat(43)}`;
const STUDIO = "00000000-0000-4000-8000-000000000001";
const future = () => new Date(Date.now() + 86_400_000);

type Rpc = { fn: string; args: Record<string, unknown> };
function fakeAdmin(answer: (call: Rpc) => { data: unknown; error: unknown } | Promise<never>) {
  const calls: Rpc[] = [];
  const admin = {
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      return { abortSignal: () => answer({ fn, args }) };
    },
  } as unknown as SupabaseClient;
  return { admin, calls };
}

afterEach(() => vi.restoreAllMocks());

describe("short ids", () => {
  it("are 22 base64url characters carrying 128 CSPRNG bits, every character GSM-7 and URL-safe", () => {
    const ids = new Set(Array.from({ length: 2000 }, newSmsShortId));
    expect(ids.size).toBe(2000);
    for (const id of ids) {
      expect(id).toHaveLength(SMS_SHORT_ID_LENGTH);
      expect(isSmsShortId(id)).toBe(true);
    }
    expect(SMS_SHORT_ID_LENGTH).toBe(22);
    expect(Buffer.from(newSmsShortId(), "base64url")).toHaveLength(16);
  });

  it("are not sequential: consecutive ids share no common prefix or step", () => {
    const a = newSmsShortId();
    const b = newSmsShortId();
    expect(a.slice(0, 4)).not.toBe(b.slice(0, 4));
  });

  it("answers a malformed id like an unknown one: one lookup each, one miss log, never the id", async () => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { admin, calls } = fakeAdmin(() => ({ data: [], error: null }));
    const bad = ["", "short", "a".repeat(23), "abc/def$ghij", "../manage/x", null, 12];
    for (const id of bad) expect(await resolveSmsShortLink(admin, id)).toBeNull();
    expect(calls).toHaveLength(bad.length);
    expect(log.mock.calls).toHaveLength(bad.length);
    for (const [line] of log.mock.calls) {
      expect(JSON.parse(String(line))).toEqual({ event: "sms_short_link_miss", timestamp: expect.any(String) });
    }
  });
});

describe("the sealed destination", () => {
  it("opens with its own short id and purpose only", () => {
    const id = newSmsShortId();
    const sealed = sealSmsShortLink(id, "manage", MANAGE_PATH);
    expect(sealed.idHash).toBe(smsShortIdHash(id));
    expect(sealed.ciphertext).not.toContain("manage");
    expect(openSmsShortLink(id, { purpose: "manage", ...sealed })).toBe(MANAGE_PATH);
    expect(openSmsShortLink(newSmsShortId(), { purpose: "manage", ...sealed })).toBeNull();
    expect(openSmsShortLink(id, { purpose: "intake", ...sealed })).toBeNull();
    expect(openSmsShortLink(id, { purpose: "other", ...sealed })).toBeNull();
  });

  it("never opens to a path outside the purpose's own page, so it cannot become an open redirect", () => {
    const id = newSmsShortId();
    for (const path of ["https://example.com/x", "//example.com/manage/x", "/intake/abc", "/manage/a?b=1", "/manage/"]) {
      expect(openSmsShortLink(id, { purpose: "manage", ...sealSmsShortLink(id, "manage", path) })).toBeNull();
    }
  });
});

describe("shortenSmsLink", () => {
  const args = (admin: SupabaseClient) => ({
    admin,
    studioId: STUDIO,
    purpose: "manage" as const,
    longUrl: `${ORIGIN}${MANAGE_PATH}`,
    expiresAt: future(),
  });

  it("issues a row holding only the id hash and ciphertext, and returns origin/i/<id>", async () => {
    const { admin, calls } = fakeAdmin(() => ({ data: true, error: null }));
    const url = await shortenSmsLink(args(admin));
    const m = url.match(/^https:\/\/hone\.care\/i\/([A-Za-z0-9_-]{22})$/);
    expect(m).not.toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe("issue_sms_short_link");
    const sent = JSON.stringify(calls[0].args);
    expect(sent).not.toContain(m![1]);
    expect(sent).not.toContain("e".repeat(20));
    expect(calls[0].args.p_id_hash).toBe(smsShortIdHash(m![1]));
    expect(openSmsShortLink(m![1], { purpose: "manage", nonce: calls[0].args.p_nonce, ciphertext: calls[0].args.p_ciphertext })).toBe(MANAGE_PATH);
  });

  it("the row expires exactly when the link does", async () => {
    const { admin, calls } = fakeAdmin(() => ({ data: true, error: null }));
    const a = args(admin);
    await shortenSmsLink(a);
    expect(calls[0].args.p_expires_at).toBe(a.expiresAt.toISOString());
  });

  it.each([
    ["the command is missing (0448 not applied)", () => ({ data: null, error: { code: "PGRST202", message: "not found" } })],
    ["the command refuses", () => ({ data: false, error: null })],
    ["the call throws or times out", () => Promise.reject(new Error("aborted")) as Promise<never>],
  ])("falls back to the long link unchanged when %s, and logs neither link", async (_label, answer) => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { admin } = fakeAdmin(answer);
    const a = args(admin);
    expect(await shortenSmsLink(a)).toBe(a.longUrl);
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain("e".repeat(20));
    expect(logged).not.toMatch(/\/i\//);
  });

  it("does not shorten an expired link, a foreign path, or a URL with a query", async () => {
    const { admin, calls } = fakeAdmin(() => ({ data: true, error: null }));
    expect(await shortenSmsLink({ ...args(admin), expiresAt: new Date(Date.now() - 1) })).toBe(`${ORIGIN}${MANAGE_PATH}`);
    expect(await shortenSmsLink({ ...args(admin), longUrl: `${ORIGIN}/intake/abc` })).toBe(`${ORIGIN}/intake/abc`);
    expect(await shortenSmsLink({ ...args(admin), longUrl: `${ORIGIN}${MANAGE_PATH}?x=1` })).toBe(`${ORIGIN}${MANAGE_PATH}?x=1`);
    expect(calls).toEqual([]);
  });
});

describe("resolveSmsShortLink", () => {
  it("answers the destination for a live row and null, the same way, for unknown, expired or failing lookups", async () => {
    const id = newSmsShortId();
    const sealed = sealSmsShortLink(id, "manage", MANAGE_PATH);
    const live = { purpose: "manage", nonce: sealed.nonce, ciphertext: sealed.ciphertext, expires_at: future().toISOString() };
    expect(await resolveSmsShortLink(fakeAdmin(() => ({ data: [live], error: null })).admin, id)).toBe(MANAGE_PATH);
    const expired = { ...live, expires_at: new Date(Date.now() - 1000).toISOString() };
    for (const answer of [
      () => ({ data: [], error: null }),
      () => ({ data: [expired], error: null }),
      () => ({ data: null, error: { code: "PGRST202" } }),
      () => Promise.reject(new Error("timeout")) as Promise<never>,
    ]) {
      expect(await resolveSmsShortLink(fakeAdmin(answer).admin, id)).toBeNull();
    }
  });
});

describe("a random id and a neighbouring id", () => {
  it("resolve to nothing: the neighbour's hash finds no row, and even the real row does not open under it", async () => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const real = newSmsShortId();
    const s = sealSmsShortLink(real, "manage", MANAGE_PATH);
    const row = { purpose: "manage", nonce: s.nonce, ciphertext: s.ciphertext, expires_at: future().toISOString() };
    const { admin } = fakeAdmin(({ args }) => ({ data: args.p_id_hash === s.idHash ? [row] : [], error: null }));
    const flip = (c: string) => (c === "A" ? "B" : "A");
    const neighbours = [0, 10, 21].map((i) => real.slice(0, i) + flip(real[i]) + real.slice(i + 1));
    expect(await resolveSmsShortLink(admin, real)).toBe(MANAGE_PATH);
    for (const id of [newSmsShortId(), ...neighbours]) {
      expect(isSmsShortId(id)).toBe(true);
      expect(await resolveSmsShortLink(admin, id)).toBeNull();
      expect(openSmsShortLink(id, row)).toBeNull();
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain(real.slice(0, 6));
  });
});
