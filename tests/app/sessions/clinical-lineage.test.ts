import { afterEach, describe, expect, it, vi } from "vitest";
type MaybeSingleResult = { data: unknown; error: unknown };
function makeSupabaseMock(result: MaybeSingleResult) {
  const filters: Record<string, unknown> = {};
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is"] as const) {
    builder[m] = vi.fn((...args: unknown[]) => {
      if (m === "eq") filters[String(args[0])] = args[1];
      if (m === "is") filters[`is:${String(args[0])}`] = args[1];
      return builder;
    });
  }
  builder.maybeSingle = vi.fn(async () => result);
  const from = vi.fn(() => builder);
  return { client: { from }, from, filters };
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));
import { createClient } from "@/lib/supabase/server";
import {
  assertSessionForClient,
  SessionLineageError,
} from "@/lib/sessions/session-lineage";
const STUDIO = "11111111-1111-1111-1111-111111111111";
const CLIENT_A = "22222222-2222-2222-2222-222222222222";
const CLIENT_B = "33333333-3333-3333-3333-333333333333";
const SESSION = "44444444-4444-4444-4444-444444444444";
afterEach(() => vi.clearAllMocks());
describe("assertSessionForClient", () => {
  it("resolves when the session belongs to the studio AND client", async () => {
    const mock = makeSupabaseMock({ data: { id: SESSION }, error: null });
    vi.mocked(createClient).mockResolvedValue(mock.client as never);
    await expect(
      assertSessionForClient(STUDIO, CLIENT_A, SESSION),
    ).resolves.toBeUndefined();
    expect(mock.from).toHaveBeenCalledWith("sessions");
    expect(mock.filters.id).toBe(SESSION);
    expect(mock.filters.studio_id).toBe(STUDIO);
    expect(mock.filters.client_id).toBe(CLIENT_A);
    expect(mock.filters["is:deleted_at"]).toBeNull();
  });
  it("rejects a same-studio WRONG-CLIENT session (no row) with a generic error", async () => {
    const mock = makeSupabaseMock({ data: null, error: null });
    vi.mocked(createClient).mockResolvedValue(mock.client as never);
    await expect(
      assertSessionForClient(STUDIO, CLIENT_A, SESSION),
    ).rejects.toBeInstanceOf(SessionLineageError);
    await expect(
      assertSessionForClient(STUDIO, CLIENT_B, SESSION),
    ).rejects.toThrow("Treatment session not found.");
  });
  it("rejects on a DB error generically (never leaks the provider message)", async () => {
    const mock = makeSupabaseMock({
      data: null,
      error: { message: "secret db internals", code: "XX" },
    });
    vi.mocked(createClient).mockResolvedValue(mock.client as never);
    await expect(
      assertSessionForClient(STUDIO, CLIENT_A, SESSION),
    ).rejects.toThrow("Treatment session not found.");
    await expect(
      assertSessionForClient(STUDIO, CLIENT_A, SESSION),
    ).rejects.not.toThrow(/secret db internals/);
  });
  it("rejects missing args without touching the DB", async () => {
    const mock = makeSupabaseMock({ data: { id: SESSION }, error: null });
    vi.mocked(createClient).mockResolvedValue(mock.client as never);
    await expect(assertSessionForClient("", CLIENT_A, SESSION)).rejects.toThrow(
      "Treatment session not found.",
    );
    await expect(assertSessionForClient(STUDIO, "", SESSION)).rejects.toThrow(
      "Treatment session not found.",
    );
    await expect(assertSessionForClient(STUDIO, CLIENT_A, "")).rejects.toThrow(
      "Treatment session not found.",
    );
    expect(mock.from).not.toHaveBeenCalled();
  });
});
