import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const upload = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { role: "owner" }, studio: { id: "s" } }) }));
vi.mock("@/lib/insurance/server", () => ({ insuranceAccess: async () => ({ available: true, enabled: true, role: "owner" }) }));
vi.mock("@/lib/insurance/documents", () => ({ finishUpload: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc, storage: { from: () => ({ createSignedUploadUrl: upload }) } }) }));

import { recordChecksAction, startDocumentAction } from "@/app/(app)/insurance/actions";

beforeEach(() => { rpc.mockReset(); upload.mockReset(); });

describe("recording one answer for several clients", () => {
  it("sends the form's own id for every case, for any id the browser makes", async () => {
    rpc.mockResolvedValue({ data: [{ result: "saved", id: "x" }], error: null });
    for (let i = 0; i < 50; i++) {
      const request = randomUUID(), cases = [randomUUID(), randomUUID()];
      rpc.mockClear();
      expect(await recordChecksAction({ cases: [...cases, cases[0]], request, result: "inactive", treatment: "not_stated", checkedAt: "2027-03-01T15:00:00Z", nextOn: "", details: {} })).toEqual({ ok: true, saved: 2 });
      expect(rpc.mock.calls.map(([, p]) => [p.p_case_id, p.p_request_id])).toEqual(cases.map((c) => [c, request]));
    }
  });
  it("says what was saved when one of them fails, and asks where a verified answer came from", async () => {
    rpc.mockResolvedValueOnce({ data: [{ result: "saved" }], error: null }).mockResolvedValueOnce({ data: null, error: { code: "57014" } });
    const input = { cases: [randomUUID(), randomUUID()], request: randomUUID(), result: "inactive", treatment: "not_stated", checkedAt: "2027-03-01T15:00:00Z", nextOn: "", details: {} };
    expect(await recordChecksAction(input)).toMatchObject({ ok: false, error: expect.stringMatching(/^1 saved\./) });
    expect(await recordChecksAction({ ...input, result: "verified" })).toMatchObject({ ok: false, error: expect.stringContaining("where the answer came from") });
  });
});

describe("sending a document again", () => {
  const input = () => ({ id: randomUUID(), client: randomUUID(), caseId: "", approvalId: "", kind: "card", fileName: "card.pdf", type: "application/pdf", size: 10, expiresOn: "" });
  it("skips the upload when the file already arrived, and only then", async () => {
    rpc.mockResolvedValue({ data: [{ result: "started", path: "s/d" }], error: null });
    upload.mockResolvedValueOnce({ data: null, error: { message: "The resource already exists" } });
    expect(await startDocumentAction(input())).toEqual({ ok: true, url: null });
    upload.mockResolvedValueOnce({ data: null, error: { message: "new row violates row-level security policy" } });
    expect(await startDocumentAction(input())).toMatchObject({ ok: false });
    upload.mockResolvedValueOnce({ data: { signedUrl: "https://files.test/x" }, error: null });
    expect(await startDocumentAction(input())).toEqual({ ok: true, url: "https://files.test/x" });
  });
});
