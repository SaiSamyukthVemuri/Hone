import { beforeEach, describe, expect, it, vi } from "vitest";

let clientFails = false;
let consent: { ok: true; ready: boolean } | { ok: false } = { ok: true, ready: true };
const ROWS: Record<string, unknown[]> = {
  session_blocks: [
    {
      machine_frequency: "27.12",
      probe_label: "F2",
      probe_key: "f2",
      probe_lot_number: "LOT-1",
      reaction_type: "erythema",
      tolerance_rating: 3,
      electrolysis_entries: [],
    },
  ],
  sessions: [{ id: "session-1", next_session_note: "Continue upper lip" }],
  appointments: [{ id: "appointment-1" }],
  clients: [{ id: "client-1" }],
  record_keeping_sterile_items: [{ id: "sterile-1" }],
  record_keeping_disinfectants: [{ id: "disinfectant-1" }],
  payment_charge_attempts: [{ id: "attempt-1" }],
  studio_availability_default: [{ is_open: true, open_time: "09:00", close_time: "17:00" }],
};
let availabilityFails = false;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (clientFails) throw new Error("connection refused");
    return {
      from(table: string) {
        const result = availabilityFails && table === "studio_availability_default"
          ? { data: null, count: null, error: { code: "57014" } }
          : { data: ROWS[table] ?? [], count: 1, error: null };
        const builder: Record<string, unknown> = {};
        for (const m of ["select", "eq", "is", "order", "limit"]) builder[m] = () => builder;
        builder.then = (resolve: (v: unknown) => unknown) => resolve(result);
        return builder;
      },
    };
  },
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/booking/queries", () => ({ getActiveServices: async () => [
  { name: "New Client Consultation", modality: "consultation", active: true, default_duration_minutes: 30 },
] }));
vi.mock("@/lib/consent/launch-readiness", () => ({
  CONSENT_SETTINGS_HREF: "/settings/consent",
  getTreatmentConsentReadiness: async () => consent,
}));
const { readGettingStartedComplete } = await import("@/lib/onboarding/getting-started");

const STUDIO = { id: "studio-1", name: "Synthetic Studio", slug: "synthetic" };
const read = () => readGettingStartedComplete(STUDIO, "Synthetic", { viewerIsOwner: true });

beforeEach(() => {
  clientFails = false;
  availabilityFails = false;
  consent = { ok: true, ready: true };
});

describe("readGettingStartedComplete (HON-108 fail-safe)", () => {
  it("answers complete when every automatic step is done", async () => {
    expect(await read()).toBe(true);
  });

  it("answers not complete when the treatment consent check fails, even with every other step done", async () => {
    consent = { ok: false };
    expect(await read()).toBe(false);
  });

  it("answers not complete when the live consent form is not ready", async () => {
    consent = { ok: true, ready: false };
    expect(await read()).toBe(false);
  });

  it("answers not complete when the opening hours cannot be read", async () => {
    availabilityFails = true;
    expect(await read()).toBe(false);
  });

  it("answers not complete when the reads throw", async () => {
    clientFails = true;
    await expect(read()).resolves.toBe(false);
  });
});
