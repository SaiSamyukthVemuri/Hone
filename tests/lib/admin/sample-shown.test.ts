import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSample, sampleRows } from "@/lib/admin/business/sample";

const H = vi.hoisted(() => ({ kappa: true, cookie: undefined as string | undefined, rows: [] as unknown[] | null }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (H.cookie ? { value: H.cookie } : undefined) }) }));
vi.mock("@/lib/sms/kappa-simulation", () => ({ onSyntheticKappa: () => H.kappa }));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: async () => undefined }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => {
  const query: Record<string, unknown> = { select: () => query, order: () => query, range: async (from: number, to: number) => (H.rows ? { data: H.rows.slice(from, to + 1), error: null } : { data: null, error: { code: "57014", message: "x" } }) };
  return { from: () => query };
} }));
const { loadSample, sampleShown } = await import("@/lib/admin/business/book-reads");

beforeEach(() => { Object.assign(H, { kappa: true, cookie: undefined, rows: [] }); vi.spyOn(console, "error").mockImplementation(() => undefined); });
const loaded = () => sampleRows(buildSample());

describe("what the sample switch says", () => {
  it("is on only while made-up studios are really shown", async () => {
    H.rows = loaded();
    expect([await sampleShown(), (await loadSample())?.book.mode]).toEqual(["on", "sample"]);
    H.cookie = "off";
    expect([await sampleShown(), await loadSample()]).toEqual(["off", null]);
  });
  it("without rows it is off until somebody asks for the sample, and then says that none is loaded", async () => {
    expect(await sampleShown()).toBe("off");
    H.cookie = "on";
    expect([await sampleShown(), await loadSample()]).toEqual(["missing", null]);
  });
  it("a read that failed is not an empty sample", async () => {
    Object.assign(H, { cookie: "on", rows: null });
    expect([await sampleShown(), await loadSample()]).toEqual(["unreadable", null]);
  });
  it("never reads a sample outside the test site", async () => {
    Object.assign(H, { kappa: false, cookie: "on", rows: loaded() });
    expect([await sampleShown(), await loadSample()]).toEqual(["off", null]);
  });
});
