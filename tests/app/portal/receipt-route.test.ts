import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/portal/documents/[kind]/[id]/route";
import { issuedRow, PAYMENT, STUDIO, CLIENT } from "@/tests/lib/billing/helpers/issued-receipt";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), session: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: mocks.session }));
vi.mock("@/lib/portal/queries", () => ({ getPortalIdentity: async () => ({ id: CLIENT }) }));

const open = (query = "") => GET(new Request(`https://hone.example.test/portal/documents/receipt/${PAYMENT}${query}`), { params: Promise.resolve({ kind: "receipt", id: PAYMENT }) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  mocks.session.mockResolvedValue({ ok: true, session: { studioId: STUDIO, clientId: CLIENT } });
});

describe("portal receipt download", () => {
  it.each(["settlement", "visit_external_payment"])("%s opens only while recorded receipts are switched on", async (source) => {
    mocks.rpc.mockResolvedValue({ data: [issuedRow({ source })], error: null });
    expect((await open(`?source=${source}`)).status).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalled();
    vi.stubEnv("HONE_CLIENT_RECORDED_RECEIPTS_ENABLED", "true");
    const response = await open(`?source=${source}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/^%PDF-/);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("issue_client_payment_receipts", expect.objectContaining({ p_sources: [source], p_payment_ids: [PAYMENT] }));
  });
  it("reads a card payment without a source, and refuses an unknown source before any read", async () => {
    mocks.rpc.mockResolvedValue({ data: [issuedRow({ source: "charge_attempt" })], error: null });
    expect((await open()).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("issue_client_payment_receipts", expect.objectContaining({ p_sources: ["charge_attempt"] }));
    expect((await open("?source=gift")).status).toBe(404);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it("answers 503 when the read fails and 404 when there is no such payment", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "57014" } });
    expect((await open()).status).toBe(503);
    log.mockRestore();
    mocks.rpc.mockResolvedValueOnce({ data: [], error: null });
    expect((await open()).status).toBe(404);
  });
});
