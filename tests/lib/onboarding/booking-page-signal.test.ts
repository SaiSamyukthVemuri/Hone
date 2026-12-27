import { beforeEach, describe, expect, it, vi } from "vitest";

let services: unknown[] = [];
let days: unknown[] = [];
let availabilityError: { code: string } | null = null;
let admission: { ok: boolean; mode?: string } = { ok: true, mode: "open" };
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const result = table === "studio_availability_default"
        ? { data: availabilityError ? null : days, error: availabilityError }
        : { data: [], count: 1, error: null };
      const builder: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "order", "limit"]) builder[m] = () => builder;
      builder.then = (resolve: (v: unknown) => unknown) => resolve(result);
      return builder;
    },
  }),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/booking/queries", () => ({ getActiveServices: async () => services }));
vi.mock("@/lib/booking/new-client-admission", () => ({ getNewClientAdmissionMode: async () => admission }));
vi.mock("@/lib/consent/launch-readiness", () => ({
  CONSENT_SETTINGS_HREF: "/settings/consent",
  getTreatmentConsentReadiness: async () => ({ ok: true, ready: true }),
}));
const { getGettingStartedSignals } = await import("@/lib/onboarding/getting-started");

const CONSULT = { name: "New Client Consultation", modality: "consultation", active: true, default_duration_minutes: 30 };
const TREATMENT = { name: "Electrolysis 30", modality: "electrolysis", active: true, default_duration_minutes: 30 };
const OPEN = { is_open: true, open_time: "09:00", close_time: "17:00" };
const CLOSED = { is_open: false, open_time: null, close_time: null };
const read = (slug: string | null = "synthetic") =>
  getGettingStartedSignals({ id: "studio-1", name: "Synthetic Studio", slug }, "Synthetic", { viewerIsOwner: true });

beforeEach(() => {
  services = [CONSULT];
  days = [OPEN];
  availabilityError = null;
  admission = { ok: true, mode: "open" };
});

describe("whether a new client can use the booking page", () => {
  it("is ready with a link, a consultation service and an open day that fits it", async () => {
    expect((await read()).bookingPage).toEqual({ state: "ready" });
  });

  it("is blocked with no open day", async () => {
    days = [CLOSED];
    expect((await read()).bookingPage).toMatchObject({ state: "blocked", href: "/settings/availability" });
  });

  it("is blocked when the only service is a treatment, which a new client cannot book", async () => {
    services = [TREATMENT];
    expect((await read()).bookingPage).toMatchObject({ state: "blocked", href: "/settings/services" });
  });

  it("is blocked when no open day is long enough for the consultation", async () => {
    days = [{ ...OPEN, close_time: "09:15" }];
    expect((await read()).bookingPage).toMatchObject({ state: "blocked", href: "/settings/availability" });
  });

  it("is blocked without a booking link", async () => {
    expect((await read(null)).bookingPage).toMatchObject({ state: "blocked", href: "/settings/booking/link" });
  });

  it("a studio that is closed to new clients is not told to add what only they need", async () => {
    services = [TREATMENT];
    admission = { ok: true, mode: "closed" };
    const s = await read();
    expect(s.bookingPage).toEqual({ state: "closed" });
    expect(s.nextStepSignalsAvailable).toBe(true);
    expect((await read(null)).bookingPage).toMatchObject({ state: "blocked", href: "/settings/booking/link" });
  });

  it.each([
    ["a waitlist studio", { ok: true, mode: "waitlist" }],
    ["a studio whose setting could not be read", { ok: false }],
  ])("%s still needs the consultation service", async (_name, setting) => {
    services = [TREATMENT];
    admission = setting;
    expect((await read()).bookingPage).toMatchObject({ state: "blocked", href: "/settings/services" });
  });

  it("a failed availability read is unknown, and withholds the next-step card", async () => {
    availabilityError = { code: "57014" };
    const s = await read();
    expect(s.bookingPage).toEqual({ state: "unknown" });
    expect(s.nextStepSignalsAvailable).toBe(false);
  });
});
