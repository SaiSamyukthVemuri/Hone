import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { exportSpec } from "@/lib/export/resource-registry";

type Row = Record<string, unknown>;

type DbState = {
  clients: Row[];
  budget: Row[];
  failUpsertWith?: { message: string } | null;
};

const STUDIO = "studio-1";
const OTHER_STUDIO = "studio-2";
const CLIENT = "client-1";
const FOREIGN_CLIENT = "client-foreign";
const PRAC = "prac-a";

const state: DbState = { clients: [], budget: [], failUpsertWith: null };

function makeFakeSupabase(db: DbState) {
  return {
    async rpc(name: string, args: Row) {
      if (name !== "upsert_client_budget_context") throw new Error(`fake supabase: unexpected rpc ${name}`);
      if (db.failUpsertWith) {
        const err = db.failUpsertWith;
        db.failUpsertWith = null;
        return { data: null, error: err };
      }
      const parent = db.clients.find((c) => c.id === args.p_client_id);
      if (!parent) return { data: null, error: { code: "42501", message: "not available" } };
      const next = {
        client_id: args.p_client_id,
        studio_id: parent.studio_id,
        budget_level: args.p_budget_level,
        budget_notes: args.p_budget_notes,
        updated_by_practitioner_id: PRAC,
      };
      const idx = db.budget.findIndex((r) => r.client_id === args.p_client_id);
      if (idx >= 0) db.budget[idx] = { ...db.budget[idx], ...next };
      else db.budget.push(next);
      return { data: null, error: null };
    },
    from(table: string) {
      return {
        select(cols: string) {
          const predicates: Array<(r: Row) => boolean> = [];
          const chain = {
            eq(col: string, val: unknown) {
              predicates.push((r) => r[col] === val);
              return chain;
            },
            async maybeSingle() {
              if (table !== "clients") {
                throw new Error(`fake supabase: unexpected select on ${table}`);
              }
              const found = db.clients.filter((r) =>
                predicates.every((p) => p(r)),
              );
              if (found.length === 0) return { data: null, error: null };
              const projection = cols.split(",").map((c) => c.trim());
              return {
                data: Object.fromEntries(
                  projection.map((c) => [c, found[0][c]]),
                ) as Row,
                error: null,
              };
            },
          };
          return chain;
        },
      };
    },
  };
}

const {
  createClientSpy,
  getCurrentPractitionerWithStudio,
  revalidatePath,
} = vi.hoisted(() => ({
  createClientSpy: vi.fn(),
  getCurrentPractitionerWithStudio: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientSpy }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio }));

import { updateClientBudgetContextAction } from "@/app/(app)/clients/[id]/budget-context-actions";
import {
  CLIENT_BUDGET_LEVELS,
  CLIENT_BUDGET_LEVEL_LABELS,
} from "@/lib/budget/levels";

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

function currentBudget(clientId = CLIENT): Row | undefined {
  return state.budget.find((r) => r.client_id === clientId);
}

beforeEach(() => {
  state.clients = [
    { id: CLIENT, studio_id: STUDIO },
    { id: FOREIGN_CLIENT, studio_id: OTHER_STUDIO },
  ];
  state.budget = [];
  state.failUpsertWith = null;
  vi.clearAllMocks();
  createClientSpy.mockResolvedValue(makeFakeSupabase(state));
  getCurrentPractitionerWithStudio.mockResolvedValue({
    practitioner: { id: PRAC },
    studio: { id: STUDIO },
  });
});

describe("client budget context: persistence", () => {
  it("A. a client with no context has no row at all (empty state, no chip)", () => {
    expect(currentBudget()).toBeUndefined();
  });

  it("B. each of the three levels round-trips exactly", async () => {
    for (const level of CLIENT_BUDGET_LEVELS) {
      state.budget = [];
      const r = await updateClientBudgetContextAction(
        form({ client_id: CLIENT, budget_level: level, budget_notes: "" }),
      );
      expect(r).toEqual({ ok: true });
      expect(currentBudget()?.budget_level).toBe(level);
    }
  });

  it("C. notes save with NO level (free text alone is valid)", async () => {
    const r = await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "",
        budget_notes: "Saving for underarms; wants to spread visits out.",
      }),
    );
    expect(r).toEqual({ ok: true });
    expect(currentBudget()?.budget_level).toBeNull();
    expect(currentBudget()?.budget_notes).toBe(
      "Saving for underarms; wants to spread visits out.",
    );
  });

  it("D. a level and notes coexist — neither overwrites the other", async () => {
    await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "somewhat_limited",
        budget_notes: "About $60 a visit.",
      }),
    );
    expect(currentBudget()).toMatchObject({
      budget_level: "somewhat_limited",
      budget_notes: "About $60 a visit.",
    });
  });

  it("E. switching level leaves exactly ONE current value, not two rows", async () => {
    await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "severely_limited",
        budget_notes: "n",
      }),
    );
    await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "no_stated_limit",
        budget_notes: "n",
      }),
    );
    expect(state.budget).toHaveLength(1);
    expect(currentBudget()?.budget_level).toBe("no_stated_limit");
  });

  it("F. clearing the level nulls it and PRESERVES the notes", async () => {
    await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "severely_limited",
        budget_notes: "Tight until the new year.",
      }),
    );
    await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "",
        budget_notes: "Tight until the new year.",
      }),
    );
    expect(currentBudget()?.budget_level).toBeNull();
    expect(currentBudget()?.budget_notes).toBe("Tight until the new year.");
  });

  it("G. clearing the notes PRESERVES the level", async () => {
    await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "somewhat_limited",
        budget_notes: "Some detail.",
      }),
    );
    await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "somewhat_limited",
        budget_notes: "",
      }),
    );
    expect(currentBudget()?.budget_level).toBe("somewhat_limited");
    expect(currentBudget()?.budget_notes).toBe("");
  });

  it("stamps the SERVER-derived practitioner, never a browser-supplied one", async () => {
    await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "no_stated_limit",
        budget_notes: "",
        updated_by_practitioner_id: "prac-attacker",
        studio_id: OTHER_STUDIO,
      }),
    );
    expect(currentBudget()?.updated_by_practitioner_id).toBe(PRAC);
    expect(currentBudget()?.studio_id).toBe(STUDIO);
  });

  it("does not trim notes (leading whitespace is deliberate structure)", async () => {
    await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "",
        budget_notes: "  indented note",
      }),
    );
    expect(currentBudget()?.budget_notes).toBe("  indented note");
  });
});

describe("client budget context: authorization", () => {
  it("H. a forged CROSS-STUDIO client id is refused and writes NOTHING", async () => {
    const r = await updateClientBudgetContextAction(
      form({
        client_id: FOREIGN_CLIENT,
        budget_level: "severely_limited",
        budget_notes: "should never be stored",
      }),
    );
    expect(r).toEqual({ ok: false, error: "Client not found." });
    expect(currentBudget(FOREIGN_CLIENT)).toBeUndefined();
    expect(state.budget).toHaveLength(0);
  });

  it("a client id that does not exist at all is refused", async () => {
    const r = await updateClientBudgetContextAction(
      form({ client_id: "nope", budget_level: "", budget_notes: "x" }),
    );
    expect(r.ok).toBe(false);
    expect(state.budget).toHaveLength(0);
  });

  it("a missing client id is refused before any DB call", async () => {
    const r = await updateClientBudgetContextAction(
      form({ budget_level: "", budget_notes: "x" }),
    );
    expect(r).toEqual({ ok: false, error: "Missing client id." });
    expect(createClientSpy).not.toHaveBeenCalled();
  });

  it("the studio is read from the SESSION, never from the form", async () => {
    const src = codeOnly(
      readFileSync(
        join(
          __dirname,
          "../../../app/(app)/clients/[id]/budget-context-actions.ts",
        ),
        "utf8",
      ),
    );
    expect(src).toContain("getCurrentPractitionerWithStudio()");
    expect(src).not.toContain("createAdminClient");
    expect(src).not.toMatch(/formData\.get\(\s*["']studio_id["']\s*\)/);
    expect(src).not.toMatch(
      /formData\.get\(\s*["'](updated_by_)?practitioner_id["']\s*\)/,
    );
  });
});

describe("client budget context: input validation", () => {
  it("a tampered level is REFUSED, not silently downgraded to null", async () => {
    const r = await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "unlimited_platinum",
        budget_notes: "",
      }),
    );
    expect(r).toEqual({ ok: false, error: "Unrecognised budget level." });
    expect(state.budget).toHaveLength(0);
  });

  it("an over-length note is refused before the write", async () => {
    const r = await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "",
        budget_notes: "x".repeat(20001),
      }),
    );
    expect(r.ok).toBe(false);
    expect(state.budget).toHaveLength(0);
  });

  it("a note at exactly the ceiling is accepted", async () => {
    const r = await updateClientBudgetContextAction(
      form({
        client_id: CLIENT,
        budget_level: "",
        budget_notes: "x".repeat(20000),
      }),
    );
    expect(r).toEqual({ ok: true });
  });

  it("a failed write reports an error and does not claim success", async () => {
    state.failUpsertWith = { message: "boom" };
    const r = await updateClientBudgetContextAction(
      form({ client_id: CLIENT, budget_level: "", budget_notes: "x" }),
    );
    expect(r.ok).toBe(false);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

const ROOT = join(__dirname, "../../..");
const PLAN_ACTIONS = readFileSync(
  join(ROOT, "app/(app)/clients/[id]/treatment-plans-actions.ts"),
  "utf8",
);
const PLAN_CARD = readFileSync(
  join(ROOT, "components/treatment-plans-card.tsx"),
  "utf8",
);
const BUDGET_CARD = readFileSync(
  join(ROOT, "components/client-budget-card.tsx"),
  "utf8",
);
const CLIENT_PAGE = readFileSync(
  join(ROOT, "app/(app)/clients/[id]/page.tsx"),
  "utf8",
);

function codeOnly(src: string): string {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}
const PLAN_ACTIONS_CODE = codeOnly(PLAN_ACTIONS);
const PLAN_CARD_CODE = codeOnly(PLAN_CARD);

describe("treatment plan: no longer a budget authority", () => {
  it("I. the plan editor sends NO budget_notes field", () => {
    expect(PLAN_CARD_CODE).not.toMatch(/fd\.set\(\s*["']budget_notes["']/);
    expect(PLAN_CARD_CODE).not.toContain("setBudget(");
  });

  it("I. the plan editor has no editable budget control", () => {
    expect(PLAN_CARD_CODE).not.toContain("Client budget notes");
    expect(PLAN_CARD_CODE).not.toMatch(/onChange=\{\(e\) => setBudget/);
  });

  it("the plan writer never writes budget_notes — the column is left ALONE", () => {
    expect(PLAN_ACTIONS_CODE).not.toMatch(/budget_notes\s*:/);
    expect(PLAN_ACTIONS_CODE).not.toMatch(
      /formData\.get\(\s*["']budget_notes["']\s*\)/,
    );
  });

  it("J. a legacy non-empty plan budget note still renders, clearly labelled", () => {
    expect(PLAN_CARD).toContain("Legacy plan budget note");
    expect(PLAN_CARD_CODE).toMatch(/\{plan\.budget_notes && \(/);
  });

  it("K. the legacy column is still typed and still exported", () => {
    const types = readFileSync(join(ROOT, "lib/types/database.ts"), "utf8");
    expect(types).toContain("budget_notes: string | null;");
    const exportSrc = readFileSync(
      join(ROOT, "app/(app)/settings/data/actions.ts"),
      "utf8",
    );
    expect(exportSpec("treatment_plans").includedColumns).toContain(
      "treatment_goal_minutes_override",
    );
    expect(exportSpec("treatment_plans").includedColumns).toContain("budget_notes");
    expect(exportSpec("treatment_plans").csvHeaders).toContain("budget_notes");
    expect(exportSpec("treatment_plans").includedColumns).toContain("budget_notes");
  });

  it("there is exactly ONE writer of client budget context, repo-wide", () => {
    const touchers = require("node:child_process")
      .execSync(
        `grep -rlE 'from\\("client_budget_context"\\)|from\\(CLIENT_BUDGET_CONTEXT_RELATION\\)' app lib components 2>/dev/null || true`,
        { cwd: ROOT, encoding: "utf8" },
      )
      .trim()
      .split("\n")
      .filter(Boolean)
      .sort();
    expect(touchers).toEqual([
      "app/(app)/settings/data/actions.ts",
      "lib/budget/queries.ts",
    ].sort());
    const writers = require("node:child_process")
      .execSync(`grep -rl 'upsert_client_budget_context' app lib components 2>/dev/null || true`, { cwd: ROOT, encoding: "utf8" })
      .trim()
      .split("\n")
      .filter(Boolean)
      .sort();
    expect(writers).toEqual(["app/(app)/clients/[id]/budget-context-actions.ts"]);

    const mutators = touchers.filter((f: string) => {
      const src = readFileSync(join(ROOT, f), "utf8");
      const idx = src.search(
        /from\("client_budget_context"\)|from\(CLIENT_BUDGET_CONTEXT_RELATION\)/,
      );
      return /\.(upsert|insert|update|delete)\(/.test(src.slice(idx, idx + 400));
    });
    expect(mutators).toEqual([]);
  });
});

describe("consultation surface", () => {
  it("L. consultation now lives under the Treatment tab; ?tab=consultation still resolves (redirect)", () => {
    expect(CLIENT_PAGE).toContain('activeTab === "treatment" && clinicalNoteSections');
    expect(CLIENT_PAGE).toContain("isLegacyProfileTab(sp.tab)");
  });

  it("the Budget card renders on that existing tab, not a new one", () => {
    const idx = CLIENT_PAGE.indexOf("<ClientBudgetCard");
    expect(idx).toBeGreaterThan(-1);
    const preceding = CLIENT_PAGE.slice(0, idx);
    expect(preceding.lastIndexOf('activeTab === "treatment"')).toBeGreaterThan(
      preceding.lastIndexOf('activeTab === "sessions"'),
    );
  });

  it("budget is NOT a client_clinical_notes kind", () => {
    const types = readFileSync(join(ROOT, "lib/types/database.ts"), "utf8");
    expect(types).toContain(
      'export type ClinicalNoteKind = "consultation" | "skin_hair_analysis";',
    );
  });

  it("the three chip labels render exactly as approved", () => {
    expect(Object.values(CLIENT_BUDGET_LEVEL_LABELS)).toEqual([
      "No stated limit",
      "Somewhat limited",
      "Severely limited",
    ]);
    for (const label of Object.values(CLIENT_BUDGET_LEVEL_LABELS)) {
      expect(BUDGET_CARD).toContain("CLIENT_BUDGET_LEVEL_LABELS");
      expect(label).not.toMatch(/unlimited/i);
    }
  });

  it("M. chips meet the 44px touch-target floor", () => {
    const chipBlock = BUDGET_CARD.slice(
      BUDGET_CARD.indexOf("CLIENT_BUDGET_LEVELS.map"),
    );
    expect(chipBlock).toContain("min-h-11");
    expect(BUDGET_CARD).toContain("flex flex-wrap gap-2");
  });

  it("M. chips are real buttons with an accessible pressed state", () => {
    expect(BUDGET_CARD).toContain('type="button"');
    expect(BUDGET_CARD).toContain("aria-pressed={selected}");
  });

  it("selecting a chip does NOT inject boilerplate into the textarea", () => {
    expect(BUDGET_CARD).toContain("onClick={() => chooseLevel(selected ? null : value)}");
    expect(BUDGET_CARD).not.toMatch(/setNotes\(/);
    expect(BUDGET_CARD).not.toMatch(/Budget classification/i);
  });
});

describe("N. budget context never reaches a client-facing surface", () => {
  it("no public/portal/email/sms/cron/stripe surface imports it", () => {
    const out = require("node:child_process")
      .execSync(
        "grep -rln 'client-budget-card\\|budget-context-actions\\|client_budget_context\\|lib/budget/' " +
          "app/book app/portal app/intake app/cancel app/reschedule app/api/cron app/api/stripe " +
          "lib/email lib/sms 2>/dev/null || true",
        { cwd: ROOT, encoding: "utf8" },
      )
      .trim();
    expect(out).toBe("");
  });

  it("the card documents itself as practitioner-only", () => {
    expect(BUDGET_CARD).toMatch(/never shown to the client/i);
  });
});
