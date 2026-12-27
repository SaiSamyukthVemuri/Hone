import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { expect, it, vi } from "vitest";

function serverReact() {
  const req = createRequire(import.meta.url);
  const pkg = req.resolve("react/package.json");
  return req(resolve(dirname(pkg), req(pkg).exports["."]["react-server"]));
}

vi.mock("react", () => serverReact());

const reads = vi.hoisted(() => ({
  services: vi.fn(async () => []),
  days: vi.fn(async () => []),
  consent: vi.fn(async () => ({ ok: true, ready: true })),
  admission: vi.fn(async () => ({ ok: true, mode: "open", source: "persisted" })),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/booking/queries", () => ({ getActiveServices: reads.services }));
vi.mock("@/lib/booking/studio-wide-availability", () => ({ getStudioWideDefaultsSafe: reads.days }));
vi.mock("@/lib/booking/new-client-admission", () => ({ getNewClientAdmissionMode: reads.admission }));
vi.mock("@/lib/consent/launch-readiness", () => ({
  CONSENT_SETTINGS_HREF: "/settings/consent", getTreatmentConsentReadiness: reads.consent,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      select() { return this; }, eq() { return this; }, is() { return this; }, order() { return this; },
      limit: async () => ({ data: [], error: null }),
    }),
  }),
}));

const { getGettingStartedSignals } = await import("@/lib/onboarding/getting-started");
const { getNewClientReadiness, setupServices } = await import("@/lib/booking/new-client-readiness");

async function render(ids: string[]) {
  const internals = serverReact().__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.A;
  const scope = new Map();
  internals.A = { getCacheForType(factory: () => unknown) {
    if (!scope.has(factory)) scope.set(factory, factory());
    return scope.get(factory);
  } };
  try {
    return await Promise.all(ids.map(async (id) => {
      const studio = { id, name: id, slug: id, timezone: "UTC", default_appointment_duration_minutes: 30,
        buffer_minutes: 0, public_booking_horizon_months: 3 } as const;
      return Promise.all([
        getNewClientReadiness(studio),
        getGettingStartedSignals({ ...studio }, "Synthetic", { viewerIsOwner: true }),
        setupServices(studio.id).then((services) => services.length),
      ]);
    }));
  } finally {
    internals.A = previous;
  }
}

it("shares each setup read across owner cards, isolated by studio and by server request", async () => {
  const first = await render(["a", "b"]);
  expect(first[0][2]).toBe(0);
  expect(first[0][1].liveTreatmentConsent).toBe(true);
  for (const read of Object.values(reads)) expect(read).toHaveBeenCalledTimes(2);
  reads.consent.mockResolvedValue({ ok: true, ready: false });
  const next = await render(["a"]);
  expect(next[0][1].liveTreatmentConsent).toBe(false);
  for (const read of Object.values(reads)) expect(read).toHaveBeenCalledTimes(3);
});
