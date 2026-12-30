import { afterEach, expect, it, vi } from "vitest";

const init = vi.hoisted(() => vi.fn<(options: Record<string, unknown>) => void>());
vi.mock("@sentry/nextjs", () => ({
  init,
  withSentryConfig: (config: unknown) => config,
  captureRouterTransitionStart: vi.fn(),
}));

const KAPPA = "prj_9hobrfstLFazRbAr1sGHsfiJLlZl";
const LIVE = "prj_pJUjs6ImP01FBPqrZyiJRpbpJ2mk";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  init.mockClear();
});

it.each([
  [KAPPA, "production", "kappa"],
  [LIVE, "production", "vercel-production"],
  [KAPPA, "preview", undefined],
  [LIVE, "preview", undefined],
  [undefined, undefined, undefined],
  ["other-project", "production", undefined],
] as const)("labels browser, node and edge consistently for %s / %s", async (project, target, expected) => {
  vi.stubEnv("VERCEL_PROJECT_ID", project);
  vi.stubEnv("VERCEL_ENV", target);
  const { default: build } = await import("../../../next.config");
  const label = build.env?.HONE_SENTRY_ENVIRONMENT;
  expect(label || undefined).toBe(expected);
  vi.stubEnv("HONE_SENTRY_ENVIRONMENT", label);
  vi.stubEnv("VERCEL_PROJECT_ID", undefined);
  await import("../../../instrumentation-client");
  await import("../../../sentry.server.config");
  await import("../../../sentry.edge.config");
  expect(init).toHaveBeenCalledTimes(3);
  for (const [options] of init.mock.calls) {
    if (expected) expect(options.environment).toBe(expected);
    else expect(options).not.toHaveProperty("environment");
    expect(options.sendDefaultPii).toBe(false);
    expect(options.beforeSend).toBeTypeOf("function");
  }
});
