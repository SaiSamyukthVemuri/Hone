import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { signVisitPortraits } from "@/app/(app)/clients/[id]/images/sign-treatment-image";

const { read, sign, query } = vi.hoisted(() => {
  const read = vi.fn();
  const sign = vi.fn();
  const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
    then: (done: (r: unknown) => void) => done(read()) };
  return { read, sign, query };
});
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: () => query }) }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ createSignedUrls: sign }) } }),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: vi.fn() }));

const row = (id: string, client: string) => ({
  id, client_id: client, studio_id: "studio", storage_bucket: "treatment-images", storage_path: `studio/${client}/${id}.jpg`,
});
const ids = new Map([["a", "first"], ["b", "second"]]);
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("HONE_CLIENT_PORTRAIT_ENABLED", "true");
  read.mockReturnValue({ data: [row("first", "a"), row("second", "b")] });
  sign.mockImplementation(async (paths: string[]) => ({
    data: paths.map(path => ({ path, signedUrl: "synthetic/" + path })).reverse(),
  }));
});
afterEach(() => { vi.unstubAllEnvs(); });

it("does no photo work for an empty list or when the studio feature is off", async () => {
  await signVisitPortraits("studio", new Map());
  vi.stubEnv("HONE_CLIENT_PORTRAIT_ENABLED", "false");
  expect(await signVisitPortraits("studio", ids)).toEqual(new Map());
  expect(read).not.toHaveBeenCalled();
  expect(sign).not.toHaveBeenCalled();
});

it("keeps one read and two batches for the day and matches returned thumbnails by path", async () => {
  const result = await signVisitPortraits("studio", ids);
  expect(read).toHaveBeenCalledTimes(1);
  expect(query.eq).toHaveBeenCalledWith("studio_id", "studio");
  expect(query.in).toHaveBeenCalledWith("id", ["first", "second"]);
  expect(query.in).toHaveBeenCalledWith("client_id", ["a", "b"]);
  for (const field of ["session_id", "session_block_id", "deleted_at"]) expect(query.is).toHaveBeenCalledWith(field, null);
  expect(sign).toHaveBeenCalledTimes(2);
  expect(sign).toHaveBeenNthCalledWith(1, ["studio/a/first.jpg", "studio/b/second.jpg"], 60);
  expect(result.get("a")).toBe("synthetic/studio/a/first.thumb.webp");
  expect(result.get("b")).toBe("synthetic/studio/b/second.thumb.webp");
});

it("never signs a photo belonging to a different client, studio or path", async () => {
  read.mockReturnValue({ data: [row("first", "b"), { ...row("second", "b"), studio_id: "elsewhere" },
    { ...row("first", "a"), storage_path: "studio/b/first.jpg" }] });
  expect(await signVisitPortraits("studio", ids)).toEqual(new Map());
  expect(sign).not.toHaveBeenCalled();
});

it("requires original signing and falls back to initials on failure", async () => {
  sign.mockResolvedValueOnce({ data: [] });
  expect(await signVisitPortraits("studio", ids)).toEqual(new Map());
  expect(sign).toHaveBeenCalledTimes(1);
  sign.mockRejectedValueOnce(new Error("unavailable"));
  expect(await signVisitPortraits("studio", ids)).toEqual(new Map());
});
