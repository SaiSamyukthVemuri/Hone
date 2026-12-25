import { beforeEach, describe, expect, it, vi } from "vitest";

const steps: string[] = [];
const rpc = vi.fn(), sign = vi.fn(), access = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ studio: { id: "studio-1" } }) }));
vi.mock("@/lib/insurance/server", () => ({ insuranceAccess: (...a: unknown[]) => access(...a) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: (...a: unknown[]) => { steps.push("noted"); return rpc(...a); } }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ storage: { from: (bucket: string) => ({ createSignedUrl: (...a: unknown[]) => { steps.push("linked"); return sign(bucket, ...a); } }) } }) }));

import { GET } from "@/app/(app)/insurance/documents/[id]/route";

const ID = "0b8f4f0e-4a4e-4f7b-9a55-0d5a7f1c2e11";
const open = (id = ID) => GET(new Request("https://hone.test/x"), { params: Promise.resolve({ id }) });

beforeEach(() => {
  steps.length = 0;
  access.mockReset().mockResolvedValue({ role: "practitioner" });
  rpc.mockReset().mockResolvedValue({ data: "saved", error: null });
  sign.mockReset().mockResolvedValue({ data: { signedUrl: "https://files.test/one-minute" }, error: null });
});

describe("opening a private insurance file", () => {
  it("notes the opening first, then makes a link for one minute on the checked studio's path", async () => {
    const r = await open();
    expect(steps).toEqual(["noted", "linked"]);
    expect(rpc).toHaveBeenCalledWith("insurance_note_use", { p_studio_id: "studio-1", p_subject: "insurance_documents", p_id: ID, p_action: "opened" });
    expect(sign).toHaveBeenCalledWith("insurance-documents", `studio-1/${ID}`, 60);
    expect([r.status, r.headers.get("location"), r.headers.get("cache-control")]).toEqual([303, "https://files.test/one-minute", "private, no-store"]);
  });
  it("makes no link when the database refuses, fails or no longer has the file", async () => {
    for (const answer of [{ data: "not_authorized", error: null }, { data: "not_found", error: null }, { data: null, error: { code: "57014" } }]) {
      rpc.mockResolvedValueOnce(answer);
      expect((await open()).status).toBe(404);
    }
    expect(sign).not.toHaveBeenCalled();
  });
  it("asks nothing for a person without insurance access or an id that isn't one", async () => {
    access.mockResolvedValueOnce({ role: null });
    expect((await open()).status).toBe(404);
    expect((await open("../other")).status).toBe(404);
    expect(steps).toEqual([]);
  });
});
