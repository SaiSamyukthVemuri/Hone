// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://hone.example.com/pricing"}
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/browser";
import { sendAllowedOnly } from "@/lib/observability/browser-transport";
import { saveBrowserChoice } from "@/lib/tracking-consent/browser-choice";

// The real library with its last step trapped. A speed sample is chosen when it
// begins and leaves when it ends, so the choice is asked when it leaves.
const left: string[] = [];

Sentry.init({
  dsn: "https://0123456789abcdef0123456789abcdef@o1.ingest.us.sentry.io/1",
  tunnel: "/monitoring",
  release: "synthetic",
  tracesSampleRate: 1,
  transport: (options) =>
    sendAllowedOnly({
      ...Sentry.makeFetchTransport(options),
      send: async (envelope) => {
        for (const [item] of envelope[1]) left.push(String((item as { type: string }).type));
        return {};
      },
    }),
});

const settle = () => Sentry.flush(2_000);
beforeEach(async () => {
  window.history.replaceState({}, "", "/pricing");
  await settle();
  left.length = 0;
});
afterAll(() => Sentry.close());

it("with a yes a speed sample leaves, on the public website only", async () => {
  saveBrowserChoice(["analytics"]);
  Sentry.startSpan({ name: "sample", forceTransaction: true }, () => {});
  await settle();
  expect(left).toEqual(["transaction"]);
  window.history.replaceState({}, "", "/book/glow");
  Sentry.startSpan({ name: "sample", forceTransaction: true }, () => {});
  await settle();
  expect(left).toEqual(["transaction"]);
});

it("a speed sample that began during a yes does not leave after it is withdrawn", async () => {
  saveBrowserChoice(["analytics"]);
  const page = Sentry.startInactiveSpan({ name: "page", forceTransaction: true });
  const single = Sentry.startInactiveSpan({ name: "largest paint", experimental: { standalone: true } });
  saveBrowserChoice([]);
  single.end();
  page.end();
  await settle();
  expect(left).toEqual([]);
});

it("an error leaves whatever the choice is, and a visit record never does", async () => {
  for (const choice of [[], ["analytics"]] as const) {
    left.length = 0;
    saveBrowserChoice(choice);
    Sentry.startSession();
    Sentry.captureSession();
    Sentry.captureException(new Error("synthetic"));
    await settle();
    expect(left).toEqual(["event"]);
  }
});
