import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import {
  adminModuleImports,
  clientFactoryProof,
  insertReceiverProof,
} from "./helpers/supabase-write-census";
import { join } from "node:path";

const TABLES = [
  "sessions",
  "session_blocks",
  "session_block_areas",
  "electrolysis_entries",
  "laser_entries",
  "treatment_images",
] as const;

const EXCEPTIONS: ReadonlyArray<{ file: string; fn: string }> = [];

const COMMANDS = [
  "create_block_with_entry",
  "update_block_with_entry",
  "add_electrolysis_pass",
  "soft_delete_session_block",
] as const;

const ROOTS = ["app", "lib", "components", "scripts"];
const ROOT_FILES = ["middleware.ts"];

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(p);
    }
  };
  for (const r of ROOTS) walk(r);
  for (const f of ROOT_FILES) out.push(f);
  return out;
}

type Site = { file: string; fn: string; table: string; op: string };

function directWriteSites(): Site[] {
  const sites: Site[] = [];
  const group = TABLES.join("|");
  for (const file of sourceFiles()) {
    const src = readFileSync(file, "utf8");
    const fnStarts = [...src.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)/gm)].map(
      (m) => ({ idx: m.index ?? 0, name: m[1] }),
    );
    const fromRe = new RegExp(`\\.from\\(\\s*["'](${group})["']\\s*\\)`, "g");
    let m: RegExpExecArray | null;
    while ((m = fromRe.exec(src)) !== null) {
      const table = m[1];
      let i = m.index + m[0].length;
      let depth = 0;
      let chain = "";
      while (i < src.length) {
        const ch = src[i];
        if ("([{".includes(ch)) depth++;
        else if (")]}".includes(ch)) depth--;
        else if (ch === ";" && depth <= 0) break;
        chain += ch;
        i++;
      }
      const op = /\.(insert|update|delete|upsert)\s*\(/.exec(chain);
      if (!op) continue;
      const owner = fnStarts.filter((f) => f.idx < m!.index).pop();
      sites.push({
        file: file.split("\\").join("/"),
        fn: owner?.name ?? "(top-level)",
        table,
        op: op[1],
      });
    }
  }
  return sites;
}

type ClientKind = "service-role" | "authenticated" | "unknown";

type VarSite = {
  file: string;
  fn: string;
  tableExpr: string;
  client: ClientKind;
  op: string;
};

const NON_DB_RECEIVERS = new Set(["Buffer", "Array", "Object"]);

type UnanalyzableSite = { file: string; fn: string; snippet: string };

function unanalyzableFromSites(): UnanalyzableSite[] {
  const out: UnanalyzableSite[] = [];
  for (const file of sourceFiles()) {
    const src = readFileSync(file, "utf8");
    const fnStarts = [...src.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)/gm)].map(
      (m) => ({ idx: m.index ?? 0, name: m[1] }),
    );
    for (const m of src.matchAll(/\.from\(/g)) {
      const open = (m.index ?? 0) + m[0].length - 1;
      let i = open;
      let depth = 0;
      let arg = "";
      while (i < src.length) {
        const ch = src[i];
        if ("([{".includes(ch)) depth++;
        else if (")]}".includes(ch)) {
          depth--;
          if (depth === 0) break;
        }
        if (depth >= 1 && i > open) arg += ch;
        i++;
      }
      let j = i + 1;
      let d2 = 0;
      let chain = "";
      while (j < src.length) {
        const ch = src[j];
        if ("([{".includes(ch)) d2++;
        else if (")]}".includes(ch)) d2--;
        else if (ch === ";" && d2 <= 0) break;
        chain += ch;
        j++;
      }
      if (!/\.(insert|update|delete|upsert)\s*\(/.test(chain)) continue;

      const argT = arg.trim();
      const isLiteral = /^["'][\w$]+["']$/.test(argT);
      const isIdent = /^[A-Za-z_$][\w$.]*$/.test(argT);
      const before = src.slice(Math.max(0, (m.index ?? 0) - 80), m.index ?? 0);
      const identReceiver = /[A-Za-z_$][\w$]*\s*$/.test(before);
      if (identReceiver && (isLiteral || isIdent)) continue;

      const owner = fnStarts.filter((f) => f.idx < (m.index ?? 0)).pop();
      out.push({
        file: file.split("\\").join("/"),
        fn: owner?.name ?? "(top-level)",
        snippet: `${before.slice(-40).trim()}.from(${argT})`,
      });
    }
  }
  return out;
}

function variableTableWriteSites(): VarSite[] {
  const sites: VarSite[] = [];
  for (const file of sourceFiles()) {
    const src = readFileSync(file, "utf8");
    const fnStarts = [...src.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)/gm)].map(
      (m) => ({ idx: m.index ?? 0, name: m[1] }),
    );
    const re = /([A-Za-z_$][\w$]*)\s*\.from\(\s*([A-Za-z_$][\w$.]*)\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      const [, receiver, tableExpr] = m;
      if (NON_DB_RECEIVERS.has(receiver)) continue;

      let i = m.index + m[0].length;
      let depth = 0;
      let chain = "";
      while (i < src.length) {
        const ch = src[i];
        if ("([{".includes(ch)) depth++;
        else if (")]}".includes(ch)) depth--;
        else if (ch === ";" && depth <= 0) break;
        chain += ch;
        i++;
      }
      const op = /\.(insert|update|delete|upsert)\s*\(/.exec(chain);
      if (!op) continue;

      const ownerIdx = fnStarts.filter((f) => f.idx < m!.index).pop();
      const nextIdx = fnStarts.find((f) => f.idx > (ownerIdx?.idx ?? -1))?.idx ?? src.length;
      const body = src.slice(ownerIdx?.idx ?? 0, nextIdx);

      const admin = new RegExp(`(?:const|let)\\s+${receiver}\\s*=\\s*createAdminClient\\s*\\(`);
      const authed = new RegExp(
        `(?:const|let)\\s+${receiver}\\s*=\\s*(?:await\\s+)?createClient\\s*\\(`,
      );
      const client: ClientKind = admin.test(body)
        ? "service-role"
        : authed.test(body)
          ? "authenticated"
          : "unknown";

      sites.push({
        file: file.split("\\").join("/"),
        fn: ownerIdx?.name ?? "(top-level)",
        tableExpr,
        client,
        op: op[1],
      });
    }
  }
  return sites;
}

const REVIEWED_VARIABLE_TABLE_WRITERS: ReadonlyArray<
  VarSite & { why: string }
> = [
  {
    file: "app/(app)/clients/[id]/sessions/[sessionId]/actions.ts",
    fn: "softDeleteEntry",
    tableExpr: "table",
    client: "service-role",
    op: "update",
    why:
      "Remove pass. `table` is a two-member union parameter " +
      '("electrolysis_entries" | "laser_entries"), never caller-supplied. 0169 ' +
      "left authenticated with SELECT only, so the audited soft-delete must run " +
      "as service_role AFTER getCurrentPractitionerWithStudio() + " +
      "assertSessionVisible() prove actor, studio and client lineage.",
  },
  {
    file: "lib/onboarding/state.ts",
    fn: "upsertOwner",
    tableExpr: "TABLE",
    client: "authenticated",
    op: "upsert",
    why:
      "studio_onboarding is NOT an L18 command-bound table and was never part of " +
      "the 0164-0169 revocation: authenticated still holds INSERT/UPDATE there, " +
      "and RLS scopes the row to the owner's studio. `TABLE` is a file-level " +
      'const ("studio_onboarding"), so the target is fixed at compile time. ' +
      "Legitimate — classified, not banned.",
  },
];

function directWriteSitesFor(table: string): Site[] {
  const sites: Site[] = [];
  for (const file of sourceFiles()) {
    const src = readFileSync(file, "utf8");
    const fnStarts = [...src.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)/gm)].map(
      (m) => ({ idx: m.index ?? 0, name: m[1] }),
    );
    const fromRe = new RegExp(`\\.from\\(\\s*["']${table}["']\\s*\\)`, "g");
    let m: RegExpExecArray | null;
    while ((m = fromRe.exec(src)) !== null) {
      let i = m.index + m[0].length;
      let depth = 0;
      let chain = "";
      while (i < src.length) {
        const ch = src[i];
        if ("([{".includes(ch)) depth++;
        else if (")]}".includes(ch)) depth--;
        else if (ch === ";" && depth <= 0) break;
        chain += ch;
        i++;
      }
      const op = /\.(insert|update|delete|upsert)\s*\(/.exec(chain);
      if (!op) continue;
      const owner = fnStarts.filter((f) => f.idx < m!.index).pop();
      sites.push({
        file: file.split("\\").join("/"),
        fn: owner?.name ?? "(top-level)",
        table,
        op: op[1],
      });
    }
  }
  return sites;
}

describe("L18 Phase 4 — command-bound table direct DML guard", () => {
  const sites = directWriteSites();

  it("0. the runtime writer census is reported in full", () => {
    const report = TABLES.map((t) => {
      const rows = sites.filter((s) => s.table === t);
      return (
        `${t}: ${rows.length}` +
        rows.map((s) => `\n    ${s.op.toUpperCase()} ${s.file} :: ${s.fn}`).join("")
      );
    }).join("\n");
    // eslint-disable-next-line no-console
    console.log(`\nL18 runtime writer census —\n${report}\n`);
    expect(report).toContain("session_blocks: ");
  });

  it("1. session_blocks has NO runtime direct writer", () => {
    expect(
      sites.filter((s) => s.table === "session_blocks"),
      "every session_blocks write must go through a 0166 command",
    ).toEqual([]);
  });

  it("2. electrolysis_entries has NO runtime direct writer", () => {
    expect(
      sites.filter((s) => s.table === "electrolysis_entries"),
      "every electrolysis_entries write must go through a 0166 command",
    ).toEqual([]);
  });

  it("3. session_block_areas has NO runtime direct writer", () => {
    expect(
      sites.filter((s) => s.table === "session_block_areas"),
      "area rows are written only by the commands that own the block",
    ).toEqual([]);
  });

  it("4. laser_entries has NO runtime direct writer (Phase 1A, still held)", () => {
    expect(sites.filter((s) => s.table === "laser_entries")).toEqual([]);
  });

  it("5. the total census is zero across all four tables", () => {
    expect(
      sites,
      "a direct row-DML writer on a charting table was introduced. Route it " +
        "through a reviewed command — this guard has no allowlist to add it to.",
    ).toEqual([]);
  });

  it("6. the exception list is empty and cannot silently grow", () => {
    expect(EXCEPTIONS).toHaveLength(0);
    expect(new Set(sites.map((s) => `${s.file}::${s.fn}`)).size).toBe(0);
  });

  it("7. the retired Phase 1A exception label is gone from the source tree", () => {
    const label = "TEMPORARY L18 BLOCK-ENTRY ATOMICITY EXCEPTION";
    const offenders = sourceFiles().filter((f) => readFileSync(f, "utf8").includes(label));
    expect(
      offenders,
      "the three block-coupled exceptions are retired; their label must not " +
        "survive on a function that no longer has an exception",
    ).toEqual([]);
  });

  it("8. the three retired actions now call the 0166 commands", () => {
    const blockSrc = readFileSync(
      "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
      "utf8",
    );
    const actionsSrc = readFileSync(
      "app/(app)/clients/[id]/sessions/[sessionId]/actions.ts",
      "utf8",
    );
    expect(blockSrc).toMatch(/"create_block_with_entry"/);
    expect(blockSrc).toMatch(/rpc\("update_block_with_entry"/);
    expect(blockSrc).toMatch(/rpc\("soft_delete_session_block"/);
    expect(actionsSrc).toMatch(/rpc\("add_electrolysis_pass"/);
    expect(actionsSrc).toMatch(/rpc\("create_laser_entry"/);
  });

  it("9. no application-side compensation survives", () => {
    const blockSrc = readFileSync(
      "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
      "utf8",
    );
    expect(blockSrc).not.toMatch(/Cleanup: retire the just-created block/);
  });

  it("10. every block/entry command a runtime writer calls is a reviewed one", () => {
    const called = new Set<string>();
    for (const file of sourceFiles()) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(
        /rpc\(\s*"([a-z_]*block[a-z_]*|[a-z_]*electrolysis[a-z_]*)"/g,
      )) {
        called.add(m[1]);
      }
    }
    const unknown = [...called].filter(
      (c) =>
        !(COMMANDS as readonly string[]).includes(c) &&
        !["create_session_block_with_areas", "update_session_block_with_areas"].includes(c) &&
        c !== "appointment_has_blocking_dependents" &&
        c !== "create_block_with_initial_setup" &&
        c !== "setup_readings_for_block" &&
        c !== "create_block_with_initial_setup_and_identity" &&
        c !== "record_block_machine_identity",
    );
    expect(unknown, "an unreviewed block/entry command appeared").toEqual([]);
  });

  it("11. the guard covers all six command-bound tables", () => {
    expect(TABLES).toEqual([
      "sessions",
      "session_blocks",
      "session_block_areas",
      "electrolysis_entries",
      "laser_entries",
      "treatment_images",
    ]);
  });

  it("13. sessions has NO runtime direct writer (L18 Phase 3)", () => {
    expect(
      sites.filter((s) => s.table === "sessions"),
      "every sessions write must go through a 0167 command",
    ).toEqual([]);
  });

  it("14. treatment_images has NO runtime direct writer (L18 Phase 4)", () => {
    expect(
      directWriteSitesFor("treatment_images"),
      "every treatment_images write must go through a 0168 command",
    ).toEqual([]);
  });

  it("16. the three 0168 image commands are called, and the reads are untouched", () => {
    const src =
      readFileSync("app/(app)/clients/[id]/images/actions.ts", "utf8") +
      readFileSync("app/(app)/clients/[id]/images/sign-treatment-image.ts", "utf8");
    for (const cmd of [
      "create_treatment_image_metadata",
      "set_treatment_image_note",
      "archive_treatment_image",
    ]) {
      expect(src, `${cmd} must be called`).toContain(`"${cmd}"`);
    }
    expect(src).toMatch(/createSignedUrl/);
    expect(src).toMatch(/\.from\("treatment_images"\)[\s\S]{0,80}\.select\(/);
  });

  it("17. EVERY L18 table is at zero — no exception list remains", () => {
    expect(sites).toEqual([]);
    expect(EXCEPTIONS).toHaveLength(0);
  });

  it("15. the eight 0167 session commands are the only session writers", () => {
    const src = [
      "app/(app)/clients/[id]/sessions/[sessionId]/actions.ts",
      "app/(app)/clients/[id]/sessions/new/actions.ts",
      "app/(app)/clients/[id]/treatment-plans-actions.ts",
      "app/(app)/records/actions.ts",
    ]
      .map((f) => readFileSync(f, "utf8"))
      .join("\n");
    for (const cmd of [
      "start_session",
      "set_session_price",
      "set_next_session_note",
      "set_session_performer",
      "edit_session_started_at",
      "soft_delete_session",
      "set_session_treatment_plan",
      "set_session_aftercare_explained",
    ]) {
      expect(src, `${cmd} must be called`).toContain(`"${cmd}"`);
    }
  });

  it("12. no charting-table write runs through the admin client", () => {
    const actionsSrc = readFileSync(
      "app/(app)/clients/[id]/sessions/[sessionId]/actions.ts",
      "utf8",
    );
    const entryAdminUses = [...actionsSrc.matchAll(/createAdminClient\(\)/g)];
    expect(
      entryAdminUses,
      "the only service-role use in this file is softDeleteEntry's 0169-forced write",
    ).toHaveLength(1);
    const entryAt = entryAdminUses[0].index ?? 0;
    const entryOwner = [
      ...actionsSrc.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)/gm),
    ]
      .filter((f) => (f.index ?? 0) < entryAt)
      .pop()?.[1];
    expect(
      entryOwner,
      "service-role in this file is permitted ONLY in softDeleteEntry",
    ).toBe("softDeleteEntry");

    const blockSrc = readFileSync(
      "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
      "utf8",
    );
    expect(
      [...blockSrc.matchAll(/createAdminClient/g)],
      "block-actions.ts must not reach service_role at all after 0178",
    ).toHaveLength(0);
  });
});

describe("L18 — dynamic `.from(variable)` writers cannot hide from the guard", () => {
  const varSites = variableTableWriteSites();
  const key = (s: { file: string; fn: string; op: string; tableExpr: string }) =>
    `${s.file}::${s.fn}::${s.op}::${s.tableExpr}`;

  it("A. the variable-table writer census is reported in full", () => {
    const report = varSites
      .map((s) => `    ${s.op.toUpperCase()} .from(${s.tableExpr}) [${s.client}] ${key(s)}`)
      .join("\n");
    // eslint-disable-next-line no-console
    console.log(`\nVariable-table writer census —\n${report || "    (none)"}\n`);
    expect(Array.isArray(varSites)).toBe(true);
  });

  it("B. the analyzer actually SEES softDeleteEntry (it is not vacuously empty)", () => {
    const found = varSites.find(
      (s) => s.fn === "softDeleteEntry" && s.op === "update",
    );
    expect(
      found,
      "the dynamic-table analyzer must detect softDeleteEntry's .from(table).update()",
    ).toBeDefined();
  });

  it("C. every variable-table writer is declared in the reviewed list", () => {
    const declared = new Set(REVIEWED_VARIABLE_TABLE_WRITERS.map(key));
    const undeclared = varSites.filter((s) => !declared.has(key(s)));
    expect(
      undeclared,
      "a new `.from(variable)` row-DML writer appeared. A variable table name " +
        "hides from the literal censuses, so it must be reviewed and declared " +
        "in REVIEWED_VARIABLE_TABLE_WRITERS before it can ship.",
    ).toEqual([]);
  });

  it("D. each declared writer still uses the client it was reviewed with", () => {
    for (const reviewed of REVIEWED_VARIABLE_TABLE_WRITERS) {
      const matches = varSites.filter((s) => key(s) === key(reviewed));
      expect(matches, `${key(reviewed)} disappeared — re-review the entry`).toHaveLength(1);
      expect(
        matches[0].client,
        `${key(reviewed)} changed Supabase client. softDeleteEntry reverting to ` +
          "the authenticated client is exactly the 42501 production outage 0169 " +
          "caused; it must stay service-role.",
      ).toBe(reviewed.client);
    }
  });

  it("D2. the census count matches the reviewed count EXACTLY", () => {
    expect(
      varSites.map(key).sort(),
      "a variable-table DML site was added to (or removed from) an already-" +
        "reviewed function. Every site is reviewed individually, not per function.",
    ).toEqual(REVIEWED_VARIABLE_TABLE_WRITERS.map(key).sort());
  });

  it("D3. no DML `.from()` has a shape the analyzer cannot reason about", () => {
    const shapes = unanalyzableFromSites();
    expect(
      shapes,
      "a row-DML `.from()` uses a shape this guard cannot analyze. Rewrite it as " +
        "`const client = createAdminClient(); client.from(<identifier or literal>)` " +
        "so the censuses can see it, or extend the analyzer deliberately.",
    ).toEqual([]);
  });

  it("E. no L18 command-bound table is written through the authenticated client", () => {
    const offenders = varSites.filter((s) => {
      if (s.client !== "authenticated") return false;
      const src = readFileSync(s.file, "utf8");
      return TABLES.some((t) => src.includes(`"${t}"`));
    });
    expect(
      offenders,
      "an authenticated-client variable-table writer sits in a file that names " +
        "an L18 table; 0169 revoked that privilege and it will 42501 in production",
    ).toEqual([]);
  });

  it("F. softDeleteEntry's table parameter stays a closed two-member union", () => {
    const src = readFileSync(
      "app/(app)/clients/[id]/sessions/[sessionId]/actions.ts",
      "utf8",
    );
    expect(src).toMatch(
      /function softDeleteEntry\(\s*table:\s*"electrolysis_entries"\s*\|\s*"laser_entries"\s*,/,
    );
    const sig = src.slice(src.indexOf("function softDeleteEntry("));
    const union = sig.slice(0, sig.indexOf(")"));
    for (const t of TABLES) {
      if (t === "electrolysis_entries" || t === "laser_entries") continue;
      expect(union).not.toContain(t);
    }
  });

  it("G. the reviewed list stays small and every entry carries a justification", () => {
    expect(REVIEWED_VARIABLE_TABLE_WRITERS.length).toBeLessThanOrEqual(2);
    for (const r of REVIEWED_VARIABLE_TABLE_WRITERS) {
      expect(r.why.length, `${key(r)} needs a real justification`).toBeGreaterThan(80);
    }
  });
});

const APPEND_ONLY_TABLE = "client_clinical_notes";

const ADMIN_CLIENT_MODULES = [
  "@/lib/supabase/admin-server",
  "@/lib/supabase/admin",
  "@/lib/supabase/service-role",
];

const APPEND_ONLY_WRITER = {
  file: "app/(app)/clients/[id]/clinical-notes-actions.ts",
  fn: "insertClinicalNote",
  op: "insert",
} as const;

describe("append-only clinical notes — exactly one reviewed INSERT writer", () => {
  const sites = directWriteSitesFor(APPEND_ONLY_TABLE);
  const siteKey = (s: { file: string; fn: string; op: string }) =>
    `${s.file}#${s.fn}.${s.op}`;

  const COMMAND = "add_client_clinical_note";
  const commandCalls = () => {
    const out: string[] = [];
    for (const dir of ["app", "lib", "components"]) {
      const stack = [join(process.cwd(), dir)];
      while (stack.length) {
        const d = stack.pop()!;
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const p = join(d, e.name);
          if (e.isDirectory()) stack.push(p);
          else if (/\.(ts|tsx)$/.test(e.name) && readFileSync(p, "utf8").includes(`rpc("${COMMAND}"`)) out.push(p.replace(process.cwd() + "/", ""));
        }
      }
    }
    return out.sort();
  };

  it("H1. NO direct runtime write site remains; the one reviewed writer is the invoker command call", () => {
    expect(
      sites.map(siteKey).sort(),
      `client_clinical_notes direct writers appeared:\n${sites.map(siteKey).join("\n")}`,
    ).toEqual([]);
    expect(commandCalls()).toEqual([APPEND_ONLY_WRITER.file]);
  });

  it("H2. that writer is an INSERT — never update, delete or upsert", () => {
    for (const s of sites) {
      expect(s.op, `${siteKey(s)} must be an insert`).toBe("insert");
    }
    for (const op of ["update", "delete", "upsert"]) {
      expect(
        sites.filter((s) => s.op === op),
        `${op} on ${APPEND_ONLY_TABLE} would break append-only`,
      ).toEqual([]);
    }
  });

  it("H3. the client factory is imported from the AUTHENTICATED module, by source not by name", () => {
    const proof = clientFactoryProof(APPEND_ONLY_WRITER.file);
    expect(proof.localName, JSON.stringify(proof, null, 2)).toBe("createClient");
    expect(proof.moduleSpecifier).toBe("@/lib/supabase/server");
    expect(proof.importedName).toBe("createClient");
  });

  it("H3b. NO admin/service-role module is imported under ANY form", () => {
    const admin = adminModuleImports(APPEND_ONLY_WRITER.file);
    expect(
      admin,
      `the append-only notes module must not import a service-role client:\n${JSON.stringify(admin, null, 2)}`,
    ).toEqual([]);
  });

  it("H3c. the command call is made on the client the AUTHENTICATED factory produced, unreassigned", () => {
    const src = readFileSync(join(process.cwd(), APPEND_ONLY_WRITER.file), "utf8");
    expect(src.match(/const supabase = await createClient\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(src).not.toMatch(/^\s*supabase\s*=[^=]/m);
    expect(src).toMatch(/supabase\.rpc\(\s*"add_client_clinical_note"/);
  });

  it("H4. no OTHER file writes the table (reads elsewhere stay reads)", () => {
    expect(new Set(sites.map((s) => s.file))).toEqual(new Set());
  });

  it("H5. anti-vacuity: the command call IS found, so an empty direct-write set means the writer moved, not that the scanner went blind", () => {
    expect(commandCalls().length).toBeGreaterThan(0);
  });

  it("H6. no unanalyzable DML shape hides a writer in the notes module", () => {
    const unanalyzable = unanalyzableFromSites().filter(
      (u) => u.file === APPEND_ONLY_WRITER.file,
    );
    expect(unanalyzable, JSON.stringify(unanalyzable, null, 2)).toEqual([]);
  });

  it("H7. the append-only table is NOT in the command-bound TABLES class", () => {
    expect(TABLES as readonly string[]).not.toContain(APPEND_ONLY_TABLE);
  });
});
