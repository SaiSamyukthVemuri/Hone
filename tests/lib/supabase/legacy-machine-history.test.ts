import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { studioHasLegacyMachineHistory } from "@/lib/supabase/queries";

const serverClient = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: serverClient }));

const profile = "dectro-apilus:xcell";
const match = { studio_id: "s" };
const missingColumn = () => Response.json({ code: "42703" }, { status: 400 });

function respondWith(...responses: Response[]) {
  const requests: Request[] = [];
  serverClient.mockResolvedValue(createClient("https://history.invalid", "fixture", {
    global: {
      fetch: async (input, init) => {
        requests.push(new Request(input, init));
        return responses.shift() ?? new Response(null, { status: 500 });
      },
    },
  }));
  return requests;
}

function expectHistoryRead(request: Request, studioId: string, legacy = false) {
  const url = new URL(request.url);
  expect(url.pathname).toBe("/rest/v1/session_blocks");
  expect(request.method).toBe("GET");
  expect(request.headers.get("prefer") ?? "").not.toContain("count=");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    select: "studio_id",
    studio_id: `eq.${studioId}`,
    deleted_at: "is.null",
    ...(legacy ? { mode: "not.is.null" } : { or: "(mode.not.is.null,machine_profile_id.eq.dectro-apilus:xcell)" }),
    limit: "1",
  });
}

describe("studioHasLegacyMachineHistory", () => {
  it("checks a single live mode or profile match in the current studio on every read", async () => {
    const requests = respondWith(Response.json([match]), Response.json([]), Response.json([]));
    expect(await studioHasLegacyMachineHistory("s", profile)).toBe(true);
    expect(await studioHasLegacyMachineHistory("other", profile)).toBe(false);
    expect(await studioHasLegacyMachineHistory("s", profile)).toBe(false);
    expect(requests).toHaveLength(3);
    expectHistoryRead(requests[0]!, "s");
    expectHistoryRead(requests[1]!, "other");
    expectHistoryRead(requests[2]!, "s");
  });

  it.each([true, false])("before 0301, asks only about a recorded mode and returns %s", async (found) => {
    const requests = respondWith(missingColumn(), Response.json(found ? [match] : []));
    expect(await studioHasLegacyMachineHistory("s", profile)).toBe(found);
    expect(requests).toHaveLength(2);
    expectHistoryRead(requests[0]!, "s");
    expectHistoryRead(requests[1]!, "s", true);
  });

  it("also falls back on other read errors and keeps the workflow available if both reads fail", async () => {
    const requests = respondWith(
      Response.json({ code: "57014" }, { status: 500 }), Response.json([]),
      missingColumn(), Response.json({ code: "57014" }, { status: 500 }),
    );
    expect(await studioHasLegacyMachineHistory("s", profile)).toBe(false);
    expect(await studioHasLegacyMachineHistory("s", profile)).toBe(true);
    expect(requests).toHaveLength(4);
  });

  it("does not mistake malformed successful responses or another studio for history", async () => {
    for (const data of [null, "x", match, [null], [{}], [{ studio_id: "other" }], [match, match]]) {
      const requests = respondWith(Response.json(data), missingColumn(), Response.json(data));
      expect(await studioHasLegacyMachineHistory("s", profile)).toBe(false);
      expect(await studioHasLegacyMachineHistory("s", profile)).toBe(false);
      expect(requests).toHaveLength(3);
    }
  });

  it.each([
    ["missing table", () => Response.json({ code: "PGRST205" }, { status: 404 })],
    ["invalid JSON", () => new Response("[")],
  ] as const)("keeps the previous no-count result for %s on either read", async (_, response) => {
    const requests = respondWith(response(), missingColumn(), response());
    expect(await studioHasLegacyMachineHistory("s", profile)).toBe(false);
    expect(await studioHasLegacyMachineHistory("s", profile)).toBe(false);
    expect(requests).toHaveLength(3);
  });
});
