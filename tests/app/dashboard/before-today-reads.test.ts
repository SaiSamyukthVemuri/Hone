import { describe, expect, it, vi } from "vitest";
import { getBeforeTodayPreviews } from "@/lib/dashboard/before-today-previews";
import { createClient } from "@/lib/supabase/server";
import { getSessionBlockAreasByBlockIds } from "@/lib/supabase/queries";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getSessionBlockAreasByBlockIds: vi.fn() }));

const studioId = "synthetic-studio";
const clientId = "synthetic-client";
const visit = { appointmentId: "synthetic-visit", clientId, startsAt: "2026-12-26T15:00:00Z" };
const session = {
  id: "synthetic-session",
  client_id: clientId,
  started_at: "2026-12-15T15:00:00Z",
  record_status: "complete",
  modality: "electrolysis",
  next_session_note: "Synthetic plan",
  aftercare_and_risks_explained_at: "2026-12-15T15:45:00Z",
  electrolysis_entries: [{ hairs_treated: 15, deleted_at: null }],
};
const block = {
  id: "synthetic-block",
  session_id: session.id,
  sort_order: 0,
  primary_area: "chin",
  machine_frequency: "27.12 MHz",
  probe_lot_number: "synthetic-lot",
  minutes_performed: 20,
};

type Table = "sessions" | "session_blocks" | "clients";
type Reply = { data: unknown; error: { code: string } | null };
const rows = {
  sessions: [session],
  session_blocks: [block],
  clients: [{ id: clientId, date_of_birth: "1990-01-01", phone: "5550100", address: "Synthetic address" }],
};

function mockReads(reply: (table: Table, data: unknown) => Promise<Reply>) {
  vi.mocked(createClient).mockResolvedValue({
    from(table: Table) {
      const query = {
        select: () => query,
        eq: (key: string, value: string) => {
          expect([key, value]).toEqual(["studio_id", studioId]);
          return query;
        },
        in: (key: string, ids: string[]) => {
          expect([key, ids]).toEqual(
            table === "sessions" ? ["client_id", [clientId]]
              : table === "clients" ? ["id", [clientId]]
                : ["session_id", [session.id]],
          );
          return query;
        },
        is: () => query,
        order: () => query,
        limit: () => query,
        then: (resolve: (value: Reply) => void, reject: (error: unknown) => void) =>
          reply(table, structuredClone(rows[table])).then(resolve, reject),
      };
      return query;
    },
  } as unknown as Awaited<ReturnType<typeof createClient>>);
}

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("dashboard visit preview reads", () => {
  it("loads profiles during session reads and completes the chart reads while the profile is pending", async () => {
    const started: string[] = [];
    const sessionsReady = Promise.withResolvers<void>();
    const clientsReady = Promise.withResolvers<void>();
    mockReads(async (table, data) => {
      started.push(table);
      if (table === "sessions") await sessionsReady.promise;
      if (table === "clients") await clientsReady.promise;
      return { data, error: null };
    });
    vi.mocked(getSessionBlockAreasByBlockIds).mockImplementation(async () => {
      started.push("areas");
      return new Map();
    });
    const result = getBeforeTodayPreviews(studioId, [clientId], [visit]);
    let complete = false;
    void result.then(() => { complete = true; });
    try {
      await nextTurn();
      expect([...started]).toEqual(expect.arrayContaining(["clients", "sessions"]));
      expect(started).toHaveLength(2);
      sessionsReady.resolve();
      await nextTurn();
      expect(started.slice(2)).toEqual(["session_blocks", "areas"]);
      expect(complete).toBe(false);
    } finally {
      sessionsReady.resolve();
      clientsReady.resolve();
      await result;
    }
    expect((await result).get(visit.appointmentId)).toMatchObject({
      unavailable: false,
      hasHistory: true,
      nextVisitNote: "Synthetic plan",
    });
    expect(getSessionBlockAreasByBlockIds).toHaveBeenCalledWith([block.id], studioId);
  });

  it("keeps chart history and suppresses false missing-field reminders when the profile read fails", async () => {
    mockReads(async (table, data) => table === "clients"
      ? { data: null, error: { code: "PGRST000" } }
      : { data, error: null });
    vi.mocked(getSessionBlockAreasByBlockIds).mockResolvedValue(new Map());
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await getBeforeTodayPreviews(studioId, [clientId], [visit]);
      expect(result.get(visit.appointmentId)).toMatchObject({
        unavailable: false,
        hasHistory: true,
        nextVisitNote: "Synthetic plan",
      });
      expect(result.get(visit.appointmentId)?.reminders).toEqual([]);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("before_today_previews_clients_read_failed"));
    } finally {
      log.mockRestore();
    }
  });
});
