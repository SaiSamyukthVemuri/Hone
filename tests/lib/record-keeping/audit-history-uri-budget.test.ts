import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}

const HISTORY_PATH = "/rest/v1/record_keeping_audit_events";

const OBSERVED_414_REQUEST_LINE_BYTES = 8192;

const CHUNK_REQUEST_LINE_BUDGET_BYTES = 4096;

const HOSTED_LENGTH_SUPABASE_URL = "https://aaaaaaaaaaaaaaaaaaaa.supabase.co";

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));

const requestLines: number[] = [];
let realFetch: typeof globalThis.fetch;

beforeEach(() => {
  requestLines.length = 0;
  process.env.NEXT_PUBLIC_SUPABASE_URL = HOSTED_LENGTH_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const href =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    if (href.includes(HISTORY_PATH)) {
      const u = new URL(href);
      requestLines.push(Buffer.byteLength(u.pathname + u.search));
    }
    return new Response("[]", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const ids = (n: number) => Array.from({ length: n }, () => randomUUID());

describe("audit history request-line budget", () => {
  it("chunks a max-size caller into requests that each stay well under the wall", async () => {
    const { getAuditEventsByRecord, AUDIT_HISTORY_ID_CHUNK } = await import(
      "@/lib/record-keeping/queries"
    );
    await getAuditEventsByRecord(randomUUID(), "sterile_item", ids(200));

    expect(requestLines.length).toBe(Math.ceil(200 / AUDIT_HISTORY_ID_CHUNK));
    expect(Math.max(...requestLines)).toBeLessThanOrEqual(
      CHUNK_REQUEST_LINE_BUDGET_BYTES,
    );
    expect(Math.max(...requestLines) * 1.5).toBeLessThan(
      OBSERVED_414_REQUEST_LINE_BYTES,
    );
  });

  it("ANTI-VACUITY: the capture is real — one id produces one small request", async () => {
    const { getAuditEventsByRecord } = await import("@/lib/record-keeping/queries");
    await getAuditEventsByRecord(randomUUID(), "disinfectant", ids(1));
    expect(requestLines.length).toBe(1);
    expect(requestLines[0]).toBeGreaterThan(0);
    expect(requestLines[0]).toBeLessThan(CHUNK_REQUEST_LINE_BUDGET_BYTES);
  });

  it("REPRODUCTION: one UNCHUNKED request at the old caller cap would have sat ~5 ids under a 414", async () => {
    const { AUDIT_HISTORY_ID_CHUNK } = await import("@/lib/record-keeping/queries");
    const { getAuditEventsByRecord } = await import("@/lib/record-keeping/queries");

    requestLines.length = 0;
    await getAuditEventsByRecord(randomUUID(), "sterile_item", ids(AUDIT_HISTORY_ID_CHUNK));
    const atChunk = requestLines[0];
    requestLines.length = 0;
    await getAuditEventsByRecord(
      randomUUID(),
      "sterile_item",
      ids(AUDIT_HISTORY_ID_CHUNK - 1),
    );
    const atChunkMinusOne = requestLines[0];
    const bytesPerId = atChunk - atChunkMinusOne;
    expect(bytesPerId).toBeGreaterThan(30);

    const base = atChunk - AUDIT_HISTORY_ID_CHUNK * bytesPerId;
    const unchunkedAt = (n: number) => base + n * bytesPerId;

    expect(unchunkedAt(200)).toBeLessThan(OBSERVED_414_REQUEST_LINE_BYTES);
    expect(unchunkedAt(206)).toBeGreaterThan(OBSERVED_414_REQUEST_LINE_BYTES);
    const headroomIds =
      (OBSERVED_414_REQUEST_LINE_BYTES - unchunkedAt(200)) / bytesPerId;
    expect(headroomIds).toBeLessThan(20);
  });
});
