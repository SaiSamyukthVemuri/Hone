import http from "node:http";
import https from "node:https";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSENT_COOKIE, encodeChoice } from "@/lib/tracking-consent/choice";
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: `${CONSENT_COOKIE}=${encodeChoice(["analytics"], new Date())}` }),
}));
const STUDIO = "11111111-2222-4333-8444-555555555555";
const PRACTITIONER = "22222222-3333-4444-8555-666666666666";
const CLIENT = "6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5";
const wire: Array<{ url: string; body: string }> = [];
const trapped: string[] = [];
async function bodyText(body: unknown): Promise<string> {
  if (body == null) return "";
  if (typeof body === "string") return body;
  const buf =
    body instanceof Uint8Array
      ? Buffer.from(body)
      : body instanceof ArrayBuffer
        ? Buffer.from(body)
        : typeof (body as Blob).arrayBuffer === "function"
          ? Buffer.from(await (body as Blob).arrayBuffer())
          : Buffer.from(String(body));
  return buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
}
beforeAll(() => {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN", "phc_dummyR18proofToken");
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", "https://us.i.posthog.example.invalid");
  vi.stubGlobal("fetch", async (input: unknown, init?: { body?: unknown }) => {
    wire.push({ url: String(input), body: await bodyText(init?.body) });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
  vi.spyOn(http, "request").mockImplementation(((...a: unknown[]) => {
    trapped.push(`http ${JSON.stringify(a[0])}`);
    throw new Error("network egress is forbidden in this test");
  }) as typeof http.request);
  vi.spyOn(https, "request").mockImplementation(((...a: unknown[]) => {
    trapped.push(`https ${JSON.stringify(a[0])}`);
    throw new Error("network egress is forbidden in this test");
  }) as typeof https.request);
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
beforeEach(() => {
  wire.length = 0;
});
async function settle(): Promise<void> {
  for (let i = 0; i < 40 && wire.length === 0; i += 1) await new Promise((r) => setTimeout(r, 25));
  await new Promise((r) => setTimeout(r, 50));
}
async function capture(event: string, properties: Record<string, string | number | boolean | null | undefined>) {
  const { captureServerEvent } = await import("@/lib/analytics/server");
  captureServerEvent({ actor: { kind: "user", id: PRACTITIONER }, event, properties });
  await settle();
}
describe("R18-1: what posthog-node puts on the wire", () => {
  it("a well-shaped event is sent with exactly its allowed properties (positive control: the capture works)", async () => {
    await capture("appointment_booked", { studio_id: STUDIO, source: "practitioner_ui", modality: "electrolysis" });
    expect(wire.length).toBeGreaterThan(0);
    const all = wire.map((w) => w.body).join("\n");
    expect(all).toContain('"appointment_booked"');
    expect(all).toContain(STUDIO);
    expect(all).toContain('"practitioner_ui"');
    expect(all).not.toContain("electrolysis");
    expect(wire.every((w) => w.url.startsWith("https://us.i.posthog.example.invalid/"))).toBe(true);
  });
  it.each([
    "appointment_booked", "client_created",
    "onboarding_wizard_completed", "onboarding_wizard_started",
    "payment_charge_executed", "payment_refunded",
    "session_started", "user_signed_in",
  ])("supported event %s still reaches the wire", async (event) => {
    await capture(event, { studio_id: STUDIO });
    expect(wire.map((entry) => entry.body).join("\n")).toContain(`"event":"${event}"`);
  });
  // Every case below must put NOTHING on the wire. A dropped case has nothing to wait
  // for, so a settle() per case always ran out its whole ~1 s bound, ten times over.
  // Fire every case first, then wait ONE settle() window: each case was already in
  // flight when the window opened, so each is still watched for the whole window,
  // and one leak turns every case red. The console.warn spy stays on for the whole
  // window, so a late warning that names an event is still caught.
  describe("dropped cases, fired together and watched over one settle() window", () => {
    const PROPERTY_CASES: ReadonlyArray<readonly [string, Record<string, string | boolean>]> = [
      ["a client id in source", { studio_id: STUDIO, source: CLIENT }],
      ["free text in source", { studio_id: STUDIO, source: "Jane Synthetic booked" }],
      ["a non-UUID studio_id", { studio_id: "studio-name" }],
      ["a visitor's own booking as the source", { studio_id: STUDIO, source: "public_booking" }],
      ["a string where a boolean belongs", { studio_id: STUDIO, is_new_session: "yes" as unknown as boolean }],
      ["an unknown provider", { provider: "password:hunter2" }],
    ];
    const UNSUPPORTED = [
      "client_created_abc123def456",
      "appointment_booked_15555550123",
      "unknown_event",
      "public_appointment_booked",
      "card_on_file_saved",
    ];
    const ID_IN_NAME = `appointment_booked_${CLIENT}`;
    let leaked: Array<{ url: string; body: string }> = [];
    const warnsDuring = new Map<string, unknown[][]>();
    let everyWarning = "";
    beforeAll(async () => {
      const { captureServerEvent } = await import("@/lib/analytics/server");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        wire.length = 0;
        const fire = (event: string, properties: Record<string, string | boolean>) => {
          const before = warn.mock.calls.length;
          captureServerEvent({ actor: { kind: "user", id: PRACTITIONER }, event, properties });
          warnsDuring.set(event + JSON.stringify(properties), warn.mock.calls.slice(before));
        };
        for (const [, props] of PROPERTY_CASES) fire("appointment_booked", props);
        fire(ID_IN_NAME, { studio_id: STUDIO });
        for (const event of UNSUPPORTED) fire(event, { studio_id: STUDIO });
        await settle();
        leaked = [...wire];
        everyWarning = warn.mock.calls.map((call) => String(call[0])).join("\n");
      } finally {
        warn.mockRestore();
      }
    });
    it.each(PROPERTY_CASES)("%s: the WHOLE event is dropped, nothing reaches the wire", (_label, props) => {
      expect(warnsDuring.has("appointment_booked" + JSON.stringify(props))).toBe(true);
      expect(leaked).toEqual([]);
    });
    it("an event name carrying an id is dropped", () => {
      expect(warnsDuring.has(ID_IN_NAME + JSON.stringify({ studio_id: STUDIO }))).toBe(true);
      expect(leaked).toEqual([]);
    });
    it.each(UNSUPPORTED)("unsupported event %s is rejected without sending or logging its name", (event) => {
      expect(leaked).toEqual([]);
      expect(warnsDuring.get(event + JSON.stringify({ studio_id: STUDIO }))).toContainEqual([
        JSON.stringify({ event: "analytics_event_name_rejected" }),
      ]);
      expect(everyWarning).not.toContain(event);
    });
  });
  it("an unknown KEY is still dropped by name (the event is sent without it)", async () => {
    await capture("client_created", { studio_id: STUDIO, client_id: CLIENT } as Record<string, string>);
    const all = wire.map((w) => w.body).join("\n");
    expect(all).toContain('"client_created"');
    expect(all.toLowerCase()).not.toContain(CLIENT);
  });
  it("no request left through http(s).request, and the trap really traps (positive control)", () => {
    expect(trapped).toEqual([]);
    expect(() => https.request("https://us.i.posthog.example.invalid/batch/")).toThrow(/forbidden/);
    expect(trapped).toHaveLength(1);
    trapped.length = 0;
  });
});
