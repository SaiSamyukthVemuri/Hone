import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const STUDIO = "11111111-1111-1111-1111-111111111111";
const RETURNING = "aaaaaaaa-0000-0000-0000-00000000000a";
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
import { createClient } from "@/lib/supabase/server";
import { getBeforeTodayPreviews } from "@/lib/dashboard/before-today-previews";
import {
  buildTodayWorkflow,
  type TodayWorkflowInput,
} from "@/lib/dashboard/today-workflow";
afterEach(() => vi.clearAllMocks());
type Row = Record<string, unknown>;
type FailMode = "error" | "reject";
type Issued = string[];
function fakeSupabase(
  tables: Record<string, Row[]>,
  failures: Record<string, FailMode>,
  issued: Issued,
) {
  return {
    from(table: string) {
      issued.push(table);
      const builder: Record<string, unknown> = {};
      for (const verb of ["select", "eq", "in", "is", "order", "limit"]) {
        builder[verb] = () => builder;
      }
      (builder as { then: unknown }).then = (
        resolve: (v: { data: Row[] | null; error: unknown }) => unknown,
        reject: (e: unknown) => unknown,
      ) => {
        const mode = failures[table];
        if (mode === "reject") {
          return reject(new Error("fetch failed"));
        }
        if (mode === "error") {
          return resolve({
            data: null,
            error: {
              code: "57014",
              message: "canceling statement due to statement timeout",
            },
          });
        }
        return resolve({ data: tables[table] ?? [], error: null });
      };
      return builder;
    },
  };
}
const SESSION_ID = "sess-1";
function sessions(): Row[] {
  return [
    {
      id: SESSION_ID,
      client_id: RETURNING,
      started_at: "2026-06-11T00:54:00Z",
      next_session_note: "Start lower on the upper lip.",
      aftercare_and_risks_explained_at: "2026-06-11T01:30:00Z",
      modality: "electrolysis",
      electrolysis_entries: [{ hairs_treated: 40, deleted_at: null }],
      laser_entries: [],
    },
  ];
}
function blocks(): Row[] {
  return [
    {
      id: "block-1",
      session_id: SESSION_ID,
      sort_order: 0,
      block_name: "Chin",
      primary_area: "Chin",
      side: null,
      custom_area_detail: null,
      mode: "thermo",
      apilus_modality: null,
      energy_level: 14,
      minutes_performed: 30,
      probe_label: "Ballet F3",
      probe_lot_number: "460941",
      machine_frequency: "27.12 MHz",
      tolerance_rating: 3,
      reaction_type: null,
      reaction_notes: null,
      caution_for_next_session: true,
      caution_note: "Went deeper than planned; check sensitivity.",
      electrolysis_entries: [],
    },
  ];
}
function clients(): Row[] {
  return [
    {
      id: RETURNING,
      date_of_birth: "1990-04-02",
      phone: "555-0100",
      address: "12 Example Street",
    },
  ];
}
function areas(): Row[] {
  return [
    {
      id: "area-1",
      session_block_id: "block-1",
      studio_id: STUDIO,
      area: "Chin",
      laterality: "not_applicable",
      display_order: 0,
      created_at: "2026-06-11T00:55:00Z",
    },
  ];
}
function allTables(): Record<string, Row[]> {
  return {
    sessions: sessions(),
    session_blocks: blocks(),
    clients: clients(),
    session_block_areas: areas(),
  };
}
async function load(
  failures: Record<string, FailMode> = {},
  tables: Record<string, Row[]> = allTables(),
) {
  const issued: Issued = [];
  vi.mocked(createClient).mockResolvedValue(
    fakeSupabase(tables, failures, issued) as unknown as Awaited<
      ReturnType<typeof createClient>
    >,
  );
  const previews = await getBeforeTodayPreviews(STUDIO, [RETURNING], []);
  const preview = previews.get(RETURNING) ?? null;
  const input: TodayWorkflowInput = {
    appointmentId: "appt-1",
    clientId: RETURNING,
    clientName: "A Client",
    timeLabel: "9:00 AM",
    status: "confirmed",
    serviceName: "Electrolysis 30",
    unavailable: preview?.unavailable ?? false,
    hasHistory: preview?.hasHistory ?? false,
    nextVisitNote: preview?.nextVisitNote ?? null,
    cautionNote: preview?.cautionNote ?? null,
    setupLine: preview?.setupLine ?? null,
    reminders: preview?.reminders ?? [],
    intake: "reviewed",
    charting: "none",
  };
  const [item] = buildTodayWorkflow([input]).items;
  return { preview, item, issued };
}
describe("A — a successful read is untouched by this change", () => {
  it("renders the full positive clinical state", async () => {
    const { preview, item, issued } = await load();
    expect(preview).not.toBeNull();
    expect(preview!.unavailable).toBe(false);
    expect(item.unavailable).toBe(false);
    expect(item.hasHistory).toBe(true);
    expect(item.caution).toBe(
      "Chin: Went deeper than planned; check sensitivity.",
    );
    expect(item.remember).toBe("Start lower on the upper lip.");
    expect(item.setup).toBe("27.12 MHz · Ballet F3 · Thermolysis · EL 14");
    expect(item.missingRecords).toEqual([]);
    expect(new Set(issued)).toEqual(
      new Set(["sessions", "session_blocks", "clients", "session_block_areas"]),
    );
  });
});
describe("B — a successful EMPTY read still licenses the existing absence", () => {
  it("no sessions at all is a proven no-history client, not unavailable", async () => {
    const { preview, item } = await load(
      {},
      { ...allTables(), sessions: [], session_blocks: [], session_block_areas: [] },
    );
    expect(preview!.unavailable).toBe(false);
    expect(item.unavailable).toBe(false);
    expect(item.hasHistory).toBe(false);
  });
  it("a charted session with NO watch or plan note still says so", async () => {
    const quiet = blocks().map((b) => ({
      ...b,
      caution_for_next_session: false,
      caution_note: null,
    }));
    const { preview, item } = await load(
      {},
      {
        ...allTables(),
        sessions: sessions().map((s) => ({ ...s, next_session_note: null })),
        session_blocks: quiet,
      },
    );
    expect(item.unavailable).toBe(false);
    expect(item.hasHistory).toBe(true);
    expect(item.caution).toBeNull();
    expect(item.remember).toBeNull();
    expect(preview!.setupLine).toBe("27.12 MHz · Ballet F3 · Thermolysis · EL 14");
  });
  it("a genuinely blank client record still produces its three chips", async () => {
    const { item } = await load(
      {},
      {
        ...allTables(),
        clients: [{ id: RETURNING, date_of_birth: null, phone: null, address: null }],
      },
    );
    expect(item.unavailable).toBe(false);
    expect(item.missingRecords).toEqual([
      "Date of birth missing from record",
      "Phone missing from record",
      "Address missing from record",
    ]);
  });
  it("an empty structured-areas read is normal legacy data, not a failure", async () => {
    const { preview, item } = await load({}, { ...allTables(), session_block_areas: [] });
    expect(item.unavailable).toBe(false);
    expect(item.hasHistory).toBe(true);
    expect(preview!.cautionNote).toBe(
      "Chin: Went deeper than planned; check sensitivity.",
    );
  });
});
const CLINICAL_READS = ["sessions", "session_blocks", "session_block_areas"] as const;
const EXPECTED_ISSUED: Record<(typeof CLINICAL_READS)[number], string[]> = {
  sessions: ["sessions", "clients"],
  session_blocks: ["sessions", "session_blocks", "clients"],
  session_block_areas: [
    "sessions",
    "session_blocks",
    "clients",
    "session_block_areas",
  ],
};
describe("C/D/E — each clinical read fails ALONE and fails CLOSED", () => {
  for (const table of CLINICAL_READS) {
    for (const mode of ["error", "reject"] as const) {
      it(`${table} — ${mode} — makes no clinical claim`, async () => {
        const { preview, item, issued } = await load({ [table]: mode });
        expect(issued).toContain(table);
        expect(new Set(issued)).toEqual(new Set(EXPECTED_ISSUED[table]));
        expect(preview!.unavailable).toBe(true);
        expect(item.unavailable).toBe(true);
        expect(preview!.rememberLine).toBeNull();
        expect(preview!.setupLine).toBeNull();
        expect(preview!.recordsLine).toBe("");
        expect(item.remember).toBeNull();
        expect(item.caution).toBeNull();
        expect(item.setup).toBeNull();
        expect(item.missingRecords).not.toContain("Treatment area not recorded");
        expect(item.missingRecords).not.toContain("Probe lot missing");
        expect(item.missingRecords).not.toContain("Aftercare not marked");
        expect(item.missingRecords).toEqual([]);
      });
    }
  }
});
describe("THE LOAD-BEARING REPRODUCTION — blocks fail over live history", () => {
  it("prints no watch/plan or setup ABSENCE while historical entries remain", async () => {
    const { preview, item } = await load({ session_blocks: "error" });
    const ok = await load();
    expect(ok.item.hasHistory).toBe(true);
    expect(ok.item.caution).not.toBeNull();
    expect(ok.item.setup).not.toBeNull();
    expect(item.unavailable).toBe(true);
    expect(item.hasHistory).toBe(false);
    expect(preview!.setupLine).toBeNull();
    expect(item.caution).toBeNull();
    expect(item.remember).toBeNull();
    expect(item.setup).toBeNull();
    expect(item.missingRecords).toEqual([]);
  });
});
describe("THE CLIENTS READ — missing-record chips are never invented", () => {
  for (const mode of ["error", "reject"] as const) {
    it(`${mode} — fabricates no missing-from-record chip`, async () => {
      const { preview, item, issued } = await load({ clients: mode });
      expect(issued).toContain("clients");
      expect(preview!.unavailable).toBe(false);
      expect(item.unavailable).toBe(false);
      expect(item.hasHistory).toBe(true);
      expect(item.caution).toBe(
        "Chin: Went deeper than planned; check sensitivity.",
      );
      expect(item.setup).toBe("27.12 MHz · Ballet F3 · Thermolysis · EL 14");
      expect(item.missingRecords).toEqual([]);
      for (const chip of item.missingRecords) {
        expect(chip).not.toMatch(/missing from record/);
      }
    });
  }
  it("the fabrication is real without the fix: every field reads null", async () => {
    const { item } = await load({}, { ...allTables(), clients: [] });
    expect(item.missingRecords).toEqual([
      "Date of birth missing from record",
      "Phone missing from record",
      "Address missing from record",
    ]);
  });
});
describe("independence — a clinical failure does not suppress TRUE record chips", () => {
  it("blocks fail, clients read fine and IS incomplete: the chips stand", async () => {
    const { item } = await load(
      { session_blocks: "error" },
      {
        ...allTables(),
        clients: [{ id: RETURNING, date_of_birth: null, phone: null, address: null }],
      },
    );
    expect(item.unavailable).toBe(true);
    expect(item.missingRecords).toEqual([
      "Date of birth missing from record",
      "Phone missing from record",
      "Address missing from record",
    ]);
  });
  it("both fail: no clinical claim AND no record claim", async () => {
    const { item } = await load({ session_blocks: "error", clients: "reject" });
    expect(item.unavailable).toBe(true);
    expect(item.missingRecords).toEqual([]);
  });
});
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const PREVIEWS = read("lib/dashboard/before-today-previews.ts");
describe("no read on this path may discard its error again", () => {
  it("every read goes through the fail-closed wrapper", () => {
    expect(PREVIEWS.match(/\.from\(/g)?.length).toBe(3);
    expect(PREVIEWS.match(/readRows\(\s*\n?\s*"before_today_previews_/g)?.length).toBe(2);
    expect(PREVIEWS.match(/readRowsInChunks\(\s*\n?\s*"before_today_previews_/g)?.length).toBe(1);
    expect(PREVIEWS).toMatch(
      /try \{\s*areasByBlock = await getSessionBlockAreasByBlockIds\([\s\S]{0,400}?\} catch \{[\s\S]{0,400}?areasFailed = true;/,
    );
    expect(PREVIEWS).not.toMatch(/const \{ data[^}]*\} = await supabase/);
  });
  it("both failure channels are handled, not just PostgREST's", () => {
    expect(PREVIEWS).toMatch(/const \{ data, error \} = await run\(\)/);
    expect(PREVIEWS).toMatch(/if \(error\) \{/);
    expect(PREVIEWS).toMatch(/\} catch \{/);
  });
  it("the clients read is classified apart from the clinical ones", () => {
    expect(PREVIEWS).toMatch(
      /const clinicalUnavailable =\s*\n?\s*sessionsRead\.failed \|\| blocksRead\.failed \|\| areasFailed;/,
    );
    expect(PREVIEWS).toMatch(/const clientRecordUnavailable = clientsRead\.failed;/);
  });
  it("logs classification only — never a message, an id, or clinical text", () => {
    const logger = PREVIEWS.slice(
      PREVIEWS.indexOf("function logReadFailure("),
      PREVIEWS.indexOf("async function readRows("),
    );
    expect(logger.length).toBeGreaterThan(100);
    expect(logger).toMatch(/code: typeof code === "string" \? code : null/);
    expect(logger).not.toMatch(/\.message/);
    expect(logger).not.toMatch(/client_id|session_id|caution|notes|phone|address/);
  });
});
