import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
type Mode =
  | { kind: "rows"; rows: unknown[] }
  | { kind: "http"; status: number; body: unknown }
  | { kind: "drop-connection" };
let mode: Mode = { kind: "rows", rows: [] };
let studioReads = 0;
let unexpected: string[] = [];
let server: http.Server;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = req.url ?? "";
    if (!url.startsWith("/rest/v1/studios?")) {
      unexpected.push(`${req.method} ${url}`);
      res.writeHead(500);
      res.end();
      return;
    }
    studioReads += 1;
    if (mode.kind === "drop-connection") {
      req.socket.destroy();
      return;
    }
    const [status, body] =
      mode.kind === "rows" ? [200, mode.rows] : [mode.status, mode.body];
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", `http://127.0.0.1:${port}`);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(() => {
  studioReads = 0;
  unexpected = [];
});
const { getStudioBySlug } = await import("@/lib/booking/queries");
const STUDIO = { id: "studio-1", slug: "willow", name: "Willow" };
describe("getStudioBySlug keeps 'absent' and 'unreadable' apart", () => {
  it("returns the studio when the read finds it", async () => {
    mode = { kind: "rows", rows: [STUDIO] };
    await expect(getStudioBySlug("willow")).resolves.toMatchObject(STUDIO);
    expect(studioReads).toBe(1);
    expect(unexpected).toEqual([]);
  });
  it("returns null ONLY when the read completed and found nothing", async () => {
    mode = { kind: "rows", rows: [] };
    await expect(getStudioBySlug("no-such-studio")).resolves.toBeNull();
    expect(studioReads).toBe(1);
  });
  it("throws, never null, when PostgREST answers with an error", async () => {
    mode = {
      kind: "http",
      status: 500,
      body: { code: "XX000", message: "upstream exploded", details: null, hint: null },
    };
    await expect(getStudioBySlug("willow")).rejects.toThrow(
      "Failed to load studio: XX000",
    );
  });
  it(
    "throws the exact Sentry message, never null, when the transport fails",
    async () => {
      mode = { kind: "drop-connection" };
      // postgrest-js retries a failed GET three times after 1 s, 2 s and 4 s.
      // Fake setTimeout so the backoff costs no wall time; the socket I/O stays real.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      let settled = false;
      const pending = getStudioBySlug("willow")
        .then(
          (value) => ({ resolved: true as const, value }),
          (error: unknown) => ({ resolved: false as const, error }),
        )
        .finally(() => {
          settled = true;
        });
      try {
        while (!settled) {
          await new Promise((resolve) => setImmediate(resolve));
          await vi.advanceTimersByTimeAsync(250);
        }
      } finally {
        vi.useRealTimers();
      }
      const outcome = await pending;
      expect(outcome.resolved, "an unreadable studio must not resolve").toBe(false);
      if (outcome.resolved) return;
      expect(outcome.error).toBeInstanceOf(Error);
      expect((outcome.error as Error).message).toBe(
        "Failed to load studio: fetch_failed",
      );
      expect(studioReads).toBe(4);
      expect(unexpected).toEqual([]);
    },
  );
});
