import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// IMPORT-01 — the SERVER boundary, exercised for real.
//
// WHAT THIS PROVES AND WHY SOURCE-PINS ARE NOT ENOUGH
// quick-import-action.test.ts greps the action source; that catches a deleted
// gate but not a gate placed after the first write, and not a gate that can be
// walked around by the arguments a caller controls. So this file INVOKES the
// two real server actions against a recording Supabase stub and asserts on the
// statements they actually attempted.
//
// The denial claim is "ZERO writes", so the stub records every insert/update
// on every table — not just the three the import is supposed to touch. A stub
// that only watched the expected tables could not tell the difference between
// "wrote nothing" and "wrote somewhere else".
//
// The operator allowlist is the REAL lib/admin.ts one, driven through
// ADMIN_EMAILS rather than mocked, so the fail-closed production behaviour is
// under test here too.

const practitioner = {
  id: "prac-1",
  role: "owner" as string,
  active: true,
  user_id: "user-1",
  // Deliberately DIFFERENT from the auth email below: the gate must read the
  // verified auth user, never this application-data column.
  email: "practitioner-row@example.com",
};

const authUser: { id: string; email: string | null } = {
  id: "33333333-3333-4333-8333-333333333333",
  email: "owner@studio.example",
};

vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner,
    studio: { id: "studio-1" },
  }),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

type Op = { table: string; verb: "insert" | "update"; rows: number };
const ops: Op[] = [];
const savedClients: Array<Record<string, unknown>> = [];

vi.mock("@/lib/supabase/server", () => {
  function builder(table: string) {
    const state: { verb: string; payload: unknown } = {
      verb: "select",
      payload: null,
    };
    const q: Record<string, unknown> = {};
    const chain = () => q;
    q.select = chain;
    q.eq = chain;
    q.is = chain;
    q.order = chain;
    q.limit = chain;
    q.insert = (payload: unknown) => {
      state.verb = "insert";
      state.payload = payload;
      ops.push({
        table,
        verb: "insert",
        rows: Array.isArray(payload) ? payload.length : 1,
      });
      return q;
    };
    q.update = (payload: unknown) => {
      state.verb = "update";
      state.payload = payload;
      ops.push({ table, verb: "update", rows: 1 });
      return q;
    };
    function result() {
      if (state.verb === "insert") {
        if (table === "import_batches") {
          return { data: { id: "batch-1" }, error: null };
        }
        if (table === "clients") {
          const rows = state.payload as Array<Record<string, unknown>>;
          return {
            data: rows.map((r, i) => ({
              id: `client-${i}`,
              name: r.name,
              email: r.email ?? null,
              phone: r.phone ?? null,
              date_of_birth: r.date_of_birth ?? null,
            })),
            error: null,
          };
        }
        return { data: [], error: null };
      }
      // An update returns the row it matched (the action now asks for it back with .select("id") and treats zero rows as a failed completion mark).
      if (state.verb === "update") return { data: [{ id: "batch-1" }], error: null };
      return { data: table === "clients" ? savedClients : [], error: null };
    }
    q.single = async () => result();
    q.maybeSingle = async () => result();
    q.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve);
    return q;
  }
  return {
    createClient: async () => ({
      from: (t: string) => builder(t),
      auth: { getUser: async () => ({ data: { user: authUser } }) },
    }),
  };
});

import {
  confirmImportAction,
  previewImportAction,
} from "@/app/(app)/settings/import/actions";
import { IMPORT_OPERATOR_ASSISTED_DENIAL } from "@/lib/import/operator-assist";

const TSV = [
  "client_name\temail\ttreatment_area\tlast_visit_date\tprobe_lot",
  "Maya Gate\tmaya-gate@example.com\tUpper lip\t2024-11-02\tL-204",
  "Maya Gate\tmaya-gate@example.com\tChin\t2024-11-15\tL-205",
  "Jordan Gate\tjordan-gate@example.com\tNeck\t2024-10-01\t",
].join("\n");

const OPERATOR = "operator@hone.care";
const ORDINARY_OWNER = "owner@studio.example";

beforeEach(() => {
  ops.length = 0;
  savedClients.length = 0;
  practitioner.role = "owner";
  practitioner.active = true;
  authUser.email = ORDINARY_OWNER;
  vi.stubEnv("ADMIN_EMAILS", OPERATOR);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function writes(): Op[] {
  return ops;
}

// ---------------------------------------------------------------------------
// 1. The ordinary studio owner — the whole point of the mitigation
// ---------------------------------------------------------------------------

describe("an ordinary studio owner cannot execute the import", () => {
  it("confirm is refused, and refused with the operator-assisted wording", async () => {
    const res = await confirmImportAction(TSV, "paper_card");
    expect(res.ok).toBe(false);
    expect(!res.ok && res.error).toBe(IMPORT_OPERATOR_ASSISTED_DENIAL);
    expect(!res.ok && res.error).toMatch(/operator-assisted/i);
  });

  it("confirm writes NOTHING — not the batch, not the clients, not anywhere", async () => {
    await confirmImportAction(TSV, "paper_card");
    expect(writes()).toEqual([]);
  });

  it("preview is refused too, so the flow has no half-open first step", async () => {
    const res = await previewImportAction(TSV);
    expect(res.ok).toBe(false);
    expect(!res.ok && res.error).toBe(IMPORT_OPERATOR_ASSISTED_DENIAL);
    expect(writes()).toEqual([]);
  });

  it("the denial is not vacuous: this exact paste DID import before the gate", async () => {
    // Same owner, same text, operator standing granted -> the pipeline runs to
    // completion. Without this, "zero writes" could just mean the fixture was
    // never importable in the first place.
    authUser.email = OPERATOR;
    const res = await confirmImportAction(TSV, "paper_card");
    expect(res.ok).toBe(true);
    expect(res.ok && res.summary.clientsCreated).toBe(2);
    expect(
      writes()
        .filter((o) => o.verb === "insert")
        .map((o) => o.table),
    ).toEqual(["import_batches", "clients", "imported_treatment_memories"]);
  });
});

// ---------------------------------------------------------------------------
// 2. Direct invocation — the UI is not the control
// ---------------------------------------------------------------------------

describe("direct server-action invocation cannot get around it", () => {
  it("calling the action directly is refused (no page render involved)", async () => {
    // Every test in this file already bypasses the page: the action is
    // imported and called as the HTTP endpoint it is. Stated explicitly here
    // because it is the claim the mitigation lives or dies on.
    const res = await confirmImportAction(TSV, "spreadsheet");
    expect(res.ok).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("no source_type value unlocks it", async () => {
    for (const source of [
      "paper_card",
      "spreadsheet",
      "jane",
      "fresha",
      "other",
      "",
      "admin",
      "operator",
      "../../etc",
    ]) {
      ops.length = 0;
      const res = await confirmImportAction(TSV, source);
      expect(res.ok, `source_type "${source}" passed the gate`).toBe(false);
      expect(writes(), `source_type "${source}" wrote`).toEqual([]);
    }
  });

  it("no paste shape unlocks it — empty, huge, or crafted", async () => {
    const huge = [
      "client_name\temail\ttreatment_area",
      ...Array.from(
        { length: 500 },
        (_, i) => `Bulk ${i}\tbulk-${i}@example.com\tUpper lip`,
      ),
    ].join("\n");
    for (const text of ["", "   ", "client_name\nOnly Header", TSV, huge]) {
      ops.length = 0;
      const res = await confirmImportAction(text, "paper_card");
      expect(res.ok).toBe(false);
      expect(writes()).toEqual([]);
    }
  });

  it("the practitioner-row email is NOT an authorization signal", async () => {
    // A practitioners.email that happens to be on the allowlist must not grant
    // operator standing; only the verified auth user counts.
    practitioner.email = OPERATOR;
    authUser.email = ORDINARY_OWNER;
    const res = await confirmImportAction(TSV, "paper_card");
    expect(res.ok).toBe(false);
    expect(writes()).toEqual([]);
    practitioner.email = "practitioner-row@example.com";
  });
});

// ---------------------------------------------------------------------------
// 3. The gate composes with the existing owner gate, and fails closed
// ---------------------------------------------------------------------------

describe("the operator check is additional to ownership, never instead of it", () => {
  it("a non-owner is still refused first, with the owner message", async () => {
    practitioner.role = "practitioner";
    authUser.email = OPERATOR;
    const res = await confirmImportAction(TSV, "paper_card");
    expect(res.ok).toBe(false);
    expect(!res.ok && res.error).toMatch(/only studio owners can import/i);
    expect(writes()).toEqual([]);
  });

  it("an INACTIVE owner is refused even with operator standing", async () => {
    practitioner.active = false;
    authUser.email = OPERATOR;
    const res = await confirmImportAction(TSV, "paper_card");
    expect(res.ok).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("an anonymous caller (no auth user) cannot be an operator", async () => {
    authUser.email = null;
    const res = await confirmImportAction(TSV, "paper_card");
    expect(res.ok).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("fails CLOSED in production when ADMIN_EMAILS is unset", async () => {
    // lib/admin.ts drops its dev-convenience fallback in production, so an
    // unconfigured prod deploy denies everyone rather than defaulting open.
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ADMIN_EMAILS", "");
    for (const email of [OPERATOR, ORDINARY_OWNER, "former-dev-fallback@example.com"]) {
      ops.length = 0;
      authUser.email = email;
      const res = await confirmImportAction(TSV, "paper_card");
      expect(res.ok, `${email} executed with no ADMIN_EMAILS in production`).toBe(
        false,
      );
      expect(writes()).toEqual([]);
    }
  });

  it("allowlist matching is case-insensitive but not prefix-loose", async () => {
    vi.stubEnv("ADMIN_EMAILS", OPERATOR);
    authUser.email = "OPERATOR@HONE.CARE";
    expect((await confirmImportAction(TSV, "paper_card")).ok).toBe(true);

    for (const nearMiss of [
      "operator@hone.care.attacker.example",
      "xoperator@hone.care",
      "operator@hone.car",
      "operator+alias@hone.care",
    ]) {
      ops.length = 0;
      authUser.email = nearMiss;
      const res = await confirmImportAction(TSV, "paper_card");
      expect(res.ok, `${nearMiss} passed the allowlist`).toBe(false);
      expect(writes()).toEqual([]);
    }
  });
});

describe("operator imports keep different clients’ histories separate", () => {
  const ambiguous = [
    ["phone", "Rowan Demo,,(202) 555-0107,,Chin", "Riley Demo,,2025550107,,Neck"],
    ["email", "Rowan Demo,shared@example.invalid,,,Chin", "Riley Demo,SHARED@example.invalid,,,Neck"],
    ["birth dates", "Rowan Demo,,2025550107,1990-04-04,Chin", "Rowan Demo,,2025550107,1991-04-04,Neck"],
  ].map(([label, first, last]) => ({
    label,
    text: [
      "client_name,email,phone,date_of_birth,treatment_area",
      first,
      "Ari Demo,ari@example.invalid,,,Forearms",
      last,
    ].join("\n"),
  }));

  it.each(ambiguous)("flags conflicting $label by row without returning client details", async ({ text }) => {
    authUser.email = OPERATOR;
    const result = await previewImportAction(text);
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/data rows 1, 3/i) });
    expect(JSON.stringify(result)).not.toMatch(/Demo|@|202555|1990|Chin|Neck/);
    expect(writes()).toEqual([]);
  });

  it.each(ambiguous)("blocks direct confirmation with conflicting $label before any write", async ({ text }) => {
    authUser.email = OPERATOR;
    const result = await confirmImportAction(text, "spreadsheet");
    expect(writes()).toEqual([]);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/data rows 1, 3/i) });
  });

  it.each([
    ["phone", ambiguous[0], "Riley Demo,,2025550107,,Neck", "Riley Demo,,,,Neck"],
    ["email", ambiguous[1], "Riley Demo,SHARED@example.invalid,,,Neck", "Riley Demo,,,,Neck"],
  ])("imports both people once the shared %s is cleared as the error advises", async (label, { text }, before, after) => {
    authUser.email = OPERATOR;
    expect(await previewImportAction(text)).toMatchObject({ ok: false, error: expect.stringContaining("clear every shared email and phone on all of their rows") });
    expect(text).toContain(before);
    expect(await confirmImportAction(text.replace(before, after), "spreadsheet")).toMatchObject({
      ok: true, summary: { clientsCreated: 3, memoriesCreated: 3 },
    });
  });

  it("imports the new person with every visit when the other one is already a client", async () => {
    authUser.email = OPERATOR;
    savedClients.push({ id: "saved-1", name: "Rowan Demo", email: "shared@example.invalid", phone: "2025550107", date_of_birth: null });
    const paste = (riley: string) => [
      "client_name,email,phone,date_of_birth,treatment_area,last_visit_date",
      "Rowan Demo,shared@example.invalid,2025550107,,Chin,2024-10-01",
      `Riley Demo,${riley},1991-04-04,Neck,2024-10-02`,
      `Riley Demo,${riley},1991-04-04,Upper lip,2024-11-02`,
    ].join("\n");
    const refused = await previewImportAction(paste("shared@example.invalid,2025550107"));
    expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/person who is not yet in Hone.*every shared email and phone.*same on each row/) });

    const corrected = paste(",");
    expect(await previewImportAction(corrected)).toMatchObject({
      ok: true,
      preview: { groups: [
        { fullName: "Rowan Demo", action: "skip_duplicate" },
        { fullName: "Riley Demo", action: "create", memoryRowCount: 2 },
      ] },
    });
    expect(await confirmImportAction(corrected, "spreadsheet")).toMatchObject({
      ok: true, summary: { clientsCreated: 1, memoriesCreated: 2 },
    });
  });

  it("limits the error to the first eight row numbers for a large group", async () => {
    authUser.email = OPERATOR;
    const text = [
      "name,email",
      ...Array.from({ length: 10 }, (_, i) => `Person ${i},family@example.invalid`),
    ].join("\n");
    expect(await previewImportAction(text)).toMatchObject({
      ok: false, error: expect.stringContaining("Data rows 1, 2, 3, 4, 5, 6, 7, 8 and 2 more"),
    });
    expect(writes()).toEqual([]);
  });

  it("keeps both visits for one client after normalizing name and phone", async () => {
    authUser.email = OPERATOR;
    const text = ambiguous[0].text.replace("Riley Demo", "ROWAN  DEMO");
    expect(await previewImportAction(text)).toMatchObject({
      ok: true, preview: { groupedClients: 2, memoriesToCreate: 3, warningGroups: 0 },
    });
    expect(await confirmImportAction(text, "spreadsheet")).toMatchObject({
      ok: true, summary: { clientsCreated: 2, memoriesCreated: 3 },
    });
    expect(writes()).toContainEqual({ table: "imported_treatment_memories", verb: "insert", rows: 3 });
  });
});
