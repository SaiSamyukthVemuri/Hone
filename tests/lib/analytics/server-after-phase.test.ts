import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import "next/dist/server/node-environment-baseline";
import { after } from "next/server";
import { cookies, headers } from "next/headers";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { createRequestStoreForRender } from "next/dist/server/async-storage/request-store";
const captureMock = vi.fn();
vi.mock("@/lib/posthog-server", () => ({
  getPostHogClient: () => ({
    capture: captureMock,
    flush: async () => {},
  }),
}));
import { captureServerEvent } from "@/lib/analytics/server";
import { CONSENT_COOKIE, encodeChoice } from "@/lib/tracking-consent/choice";
const UID = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-8222-222222222222";
const SESSION_COOKIE_NAME = "sb-test-auth-token";
const SESSION_COOKIE_VALUE = "opaque-session";
const COOKIE_HEADER = `${SESSION_COOKIE_NAME}=${SESSION_COOKIE_VALUE}; ${CONSENT_COOKIE}=${encodeChoice(["analytics"], new Date())}`;
type RequestStoreArgs = Parameters<typeof createRequestStoreForRender>;
const opened: Array<{ settle(): Promise<void> }> = [];
function openRequest(route: string, sent: Record<string, string> = { cookie: COOKIE_HEADER }) {
  const response = new EventEmitter();
  const keptAlive: Array<Promise<unknown>> = [];
  const workStore = createWorkStore({
    page: `/(app)${route}/page`,
    renderOpts: {
      waitUntil: (promise) => {
        keptAlive.push(promise);
      },
      onClose: (callback) => {
        response.on("close", callback);
      },
      onAfterTaskError: () => {},
      supportsDynamicResponse: true,
      experimental: {
        isRoutePPREnabled: false,
        cacheComponents: false,
        authInterrupts: false,
      },
    },
    isPrefetchRequest: false,
    buildId: "test",
    previouslyRevalidatedTags: [],
  });
  const requestStore = createRequestStoreForRender(
    {
      headers: sent,
    } as unknown as RequestStoreArgs[0],
    undefined,
    { pathname: route },
    {},
    { tags: [], expirationsByCacheKind: new Map() } as unknown as RequestStoreArgs[4],
    undefined,
    undefined,
    false,
    undefined,
    undefined,
    null,
  );
  const request = {
    route,
    requestStore,
    keptAlive,
    run<T>(fn: () => T): T {
      return workAsyncStorage.run(workStore, () =>
        workUnitAsyncStorage.run(requestStore, fn),
      );
    },
    closeSubscribers: () => response.listenerCount("close"),
    async clientGoesAway(): Promise<void> {
      response.emit("close");
      await new Promise((resolve) => setImmediate(resolve));
    },
    async settle(): Promise<void> {
      response.emit("close");
      await Promise.all(keptAlive);
    },
  };
  opened.push(request);
  return request;
}
async function readRequest(): Promise<{ session?: string; cookieHeader: string | null }> {
  const jar = await cookies();
  const requestHeaders = await headers();
  return {
    session: jar.get(SESSION_COOKIE_NAME)?.value,
    cookieHeader: requestHeaders.get("cookie"),
  };
}
beforeEach(() => {
  captureMock.mockReset();
});
afterEach(async () => {
  for (const request of opened.splice(0)) await request.settle();
});
const SCENARIOS = [
  {
    name: "an authenticated page render",
    route: "/dashboard",
    registerIn: "render" as const,
    schedule: () => captureServerEvent({ actor: { kind: "user", id: UID }, event: "onboarding_wizard_started" }),
  },
  {
    name: "a Server Action that re-renders its revalidated page",
    route: "/clients/[id]/sessions/[sessionId]",
    registerIn: "action" as const,
    schedule: () =>
      captureServerEvent({
        actor: { kind: "user", id: UID },
        event: "payment_charge_executed",
        properties: { studio_id: SID },
      }),
  },
];
describe.each(SCENARIOS)("SENTRY-AFTER-01: $name", (scenario) => {
  it("CONTROL: a callback handed to after() makes the rest of the request unreadable once the client goes away", async () => {
    const request = openRequest(scenario.route);
    request.requestStore.phase = scenario.registerIn;
    await request.run(async () => {
      after(async () => {});
    });
    request.requestStore.phase = "render";
    await request.run(async () => {
      await request.clientGoesAway();
      expect(request.requestStore.phase).toBe("after");
      expect(() => cookies()).toThrow(
        `Route ${scenario.route} used "cookies" inside "after(...)"`,
      );
      expect(() => headers()).toThrow(
        `Route ${scenario.route} used "headers" inside "after(...)"`,
      );
    });
  });
  it("analytics leaves the request readable after the client goes away", async () => {
    const request = openRequest(scenario.route);
    request.requestStore.phase = scenario.registerIn;
    await request.run(async () => {
      scenario.schedule();
    });
    request.requestStore.phase = "render";
    await request.run(async () => {
      await request.clientGoesAway();
      await expect(readRequest()).resolves.toEqual({
        session: SESSION_COOKIE_VALUE,
        cookieHeader: COOKIE_HEADER,
      });
      expect(request.requestStore.phase).toBe("render");
    });
    expect(request.closeSubscribers()).toBe(0);
  });
});
describe("SENTRY-AFTER-01: the dispatch itself is unchanged", () => {
  it("runs off the caller's synchronous path, kept alive by after(), and still sends", async () => {
    const request = openRequest("/dashboard");
    await request.run(async () => {
      captureServerEvent({
        actor: { kind: "user", id: UID },
        event: "client_created",
        properties: { studio_id: SID, client_name: "dropped by the allowlist" },
      });
      expect(captureMock).not.toHaveBeenCalled();
    });
    expect(request.keptAlive).toHaveLength(1);
    expect(request.closeSubscribers()).toBe(0);
    await Promise.all(request.keptAlive);
    expect(captureMock).toHaveBeenCalledTimes(1);
    expect(captureMock).toHaveBeenCalledWith({
      distinctId: UID,
      event: "client_created",
      properties: { studio_id: SID },
    });
  });
  it.each([
    ["no choice", { cookie: `${SESSION_COOKIE_NAME}=${SESSION_COOKIE_VALUE}` }],
    ["essential only", { cookie: `${CONSENT_COOKIE}=${encodeChoice([], new Date())}` }],
    ["a yes with Global Privacy Control", { cookie: COOKIE_HEADER, "sec-gpc": "1" }],
  ])("sends nothing with %s", async (_name, sent) => {
    const request = openRequest("/dashboard", sent as Record<string, string>);
    await request.run(async () => captureServerEvent({ actor: { kind: "user", id: UID }, event: "client_created" }));
    await Promise.all(request.keptAlive);
    expect(request.keptAlive).toHaveLength(1);
    expect(captureMock).not.toHaveBeenCalled();
  });
  it("outside any request scope nobody agreed: it never throws and sends nothing", async () => {
    expect(() => captureServerEvent({ actor: { kind: "user", id: UID }, event: "client_created" })).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(captureMock).not.toHaveBeenCalled();
  });
});
