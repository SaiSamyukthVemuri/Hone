import { beforeEach, describe, expect, it, vi } from "vitest";
import { getNewSessionContext } from "@/lib/sessions/new-session-context";

const request = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", async () => {
  const { PostgrestClient } = await import("@supabase/postgrest-js");
  const db = new PostgrestClient("https://studio.invalid/rest/v1", { fetch: request });
  return { createClient: async () => db };
});

const client = { id: "client", name: "Sample", allergies: "Latex" };
const visit = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const params = (index = 0) => new URL(request.mock.calls[index][0]).searchParams;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

beforeEach(() => { request.mockReset(); });

describe("new session context", () => {
  it("bounds only eligible treatment candidates and checks the appointment independently", async () => {
    const linked = [{ id: "older", deleted_at: null, appointment_id: visit }];
    request.mockResolvedValueOnce(json([{ ...client, linked, sessions: [] }]));
    expect(await getNewSessionContext("studio", "client", visit)).toEqual({ client, linked, sessions: [] });
    expect(request).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(params())).toMatchObject({
      studio_id: "eq.studio",
      id: "eq.client",
      "sessions.studio_id": "eq.studio",
      "sessions.deleted_at": "is.null",
      "sessions.or": "(record_status.is.null,record_status.neq.void)",
      "sessions.order": "started_at.desc,id.desc",
      "sessions.limit": "25",
      "linked.studio_id": "eq.studio",
      "linked.appointment_id": "eq." + visit,
      "linked.deleted_at": "is.null",
      "linked.limit": "1",
    });
    expect(params().get("select")).toContain("linked:sessions!sessions_client_same_studio_fk(");
    expect(params().get("select")).not.toMatch(/\*|pricing|practitioners/);
    expect(params().has("linked.or")).toBe(false);
  });

  it("skips the appointment for walk-ins and preserves a client with no history", async () => {
    request.mockResolvedValueOnce(json([{ ...client, sessions: [] }]));
    expect(await getNewSessionContext("studio", "client", null)).toEqual({ client, sessions: [], linked: [] });
    expect(params().get("select")).not.toContain("linked");
    expect(params().has("linked.appointment_id")).toBe(false);
  });

  it("can read legacy names when preferred name is absent", async () => {
    request.mockResolvedValueOnce(json({ code: "42703", message: "preferred_name does not exist" }, 400))
      .mockResolvedValueOnce(json([{ ...client, sessions: [] }]));
    expect((await getNewSessionContext("studio", "client", null))?.client).toEqual(client);
    expect(params().get("select")).toContain("preferred_name");
    expect(params(1).get("select")).not.toContain("preferred_name");
  });

  it("never treats an omitted chart lookup as an uncharted appointment", async () => {
    request.mockResolvedValueOnce(json([{ ...client, sessions: [] }]));
    await expect(getNewSessionContext("studio", "client", visit)).rejects.toThrow("Incomplete chart context");
  });

  it("distinguishes missing clients from failed reads", async () => {
    request.mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json({ code: "42501", message: "sensitive" }, 403));
    expect(await getNewSessionContext("studio", "client", visit)).toBeNull();
    await expect(getNewSessionContext("studio", "client", visit)).rejects.toThrow(/^Failed to load chart context: (?!.*sensitive)/);
  });
});
