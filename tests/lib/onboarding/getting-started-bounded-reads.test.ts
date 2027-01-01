import { beforeEach, describe, expect, it, vi } from "vitest";

type Read = { table: string; columns: string; counted: boolean; limit: number | null };
type Block = Record<string, unknown>;

let reads: Read[] = [];
let blocks: Block[] = [];
let chips: Block[] = [];
let chipsError: { code: string } | null = null;
let present = true;

const BLOCK: Block = {
  machine_frequency: "13.56 MHz", probe_label: "F2", probe_key: "f2", probe_lot_number: "LOT-1",
  reaction_type: null, tolerance_rating: null,
};

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const read: Read = { table, columns: "", counted: false, limit: null };
      reads.push(read);
      const builder: Record<string, unknown> = {};
      for (const m of ["eq", "is", "order"]) builder[m] = () => builder;
      builder.select = (columns: string, options?: { count?: string }) => {
        read.columns = columns;
        read.counted = options?.count !== undefined;
        return builder;
      };
      builder.limit = (n: number) => {
        read.limit = n;
        return builder;
      };
      builder.then = (resolve: (v: unknown) => unknown) => {
        if (table === "session_blocks") {
          const embedded = read.columns.includes("electrolysis_entries");
          return resolve(embedded ? { data: chipsError ? null : chips, error: chipsError } : { data: blocks, error: null });
        }
        if (table === "sessions") return resolve({ data: [{ id: "s1", next_session_note: "Chin next" }], error: null });
        return resolve({ data: present ? [{ id: "r1" }] : [], count: present ? 4000 : 0, error: null });
      };
      return builder;
    },
  }),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/booking/queries", () => ({ getActiveServices: async () => [{}] }));
// The real one reads through a service-role client, so an unstubbed call waits on the network.
vi.mock("@/lib/booking/new-client-admission", () => ({ getNewClientAdmissionMode: async () => ({ ok: true, mode: "open", source: "persisted" }) }));
vi.mock("@/lib/consent/launch-readiness", () => ({
  CONSENT_SETTINGS_HREF: "/settings/consent",
  getTreatmentConsentReadiness: async () => ({ ok: true, ready: true }),
}));
const { getGettingStartedSignals } = await import("@/lib/onboarding/getting-started");

const read = () =>
  getGettingStartedSignals({ id: "studio-1", name: "Synthetic Studio", slug: "synthetic" }, "Synthetic", { viewerIsOwner: true });
const chipReads = () => reads.filter((r) => r.columns.includes("electrolysis_entries"));
const entry = (deleted_at: string | null) => ({ electrolysis_entries: [{ observation_chips: ["Mild redness"], deleted_at }] });

beforeEach(() => {
  reads = [];
  blocks = [{ ...BLOCK, tolerance_rating: 3 }];
  chips = [];
  chipsError = null;
  present = true;
});

describe("setup signals read only what the checklist needs", () => {
  it("asks whether a row exists instead of counting a studio's whole history", async () => {
    const signals = await read();
    expect(reads.filter((r) => r.counted)).toEqual([]);
    for (const table of ["appointments", "clients", "record_keeping_sterile_items", "record_keeping_disinfectants", "payment_charge_attempts"]) {
      expect(reads.filter((r) => r.table === table).map((r) => r.limit), table).toEqual([1]);
    }
    expect([signals.appointments, signals.clients, signals.sterileItems, signals.disinfectants, signals.paymentAttempts]).toEqual([1, 1, 1, 1, 1]);
  });

  it("reports nothing recorded for an empty studio", async () => {
    present = false;
    const signals = await read();
    expect([signals.appointments, signals.clients, signals.sterileItems, signals.disinfectants, signals.paymentAttempts]).toEqual([0, 0, 0, 0, 0]);
  });

  it.each([
    ["a tolerance rating", { tolerance_rating: 1 }],
    ["a reaction type", { reaction_type: "mild_redness" }],
  ])("does not load chart entries once a block carries %s", async (_name, answer) => {
    blocks = [{ ...BLOCK, ...answer }];
    expect((await read()).hasReactionOrTolerance).toBe(true);
    expect(chipReads()).toEqual([]);
  });

  it("still finds a reaction recorded only as an observation chip", async () => {
    blocks = [BLOCK];
    chips = [entry(null)];
    expect((await read()).hasReactionOrTolerance).toBe(true);
    expect(chipReads()).toHaveLength(1);
  });

  it("ignores a chip on a deleted entry", async () => {
    blocks = [BLOCK];
    chips = [entry("2026-10-20T16:00:00Z")];
    expect((await read()).hasReactionOrTolerance).toBe(false);
  });

  it("says the steps could not be checked when the chip read fails", async () => {
    blocks = [BLOCK];
    chipsError = { code: "57014" };
    const signals = await read();
    expect(signals.nextStepSignalsAvailable).toBe(false);
    expect(signals.hasReactionOrTolerance).toBe(false);
  });
});
