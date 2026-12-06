import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import * as invitationWindow from "@/lib/waitlist/invitation-window";
import { WAIT_INVITATION_TTL_HOURS } from "@/lib/waitlist/invitation-window";
import {
  COMPOSER_FIELD_NAMES,
  emptyDraft,
  inviteSubmissionFromFormData,
} from "@/lib/waitlist/b4-invitation-draft";

const ROOT = path.resolve(__dirname, "../../..");

function sourceFiles(roots: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry === "node_modules" || entry === ".next") continue;
      const full = path.join(dir, entry);
      let isDir: boolean;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        walk(full);
        continue;
      }
      if (full.endsWith(".ts") || full.endsWith(".tsx")) out.push(full);
    }
  };
  for (const r of roots) walk(path.join(ROOT, r));
  return out;
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
}

const TS_SOURCES = sourceFiles(["app", "lib", "components"]).map((file) => ({
  file: path.relative(ROOT, file),
  code: stripComments(readFileSync(file, "utf8")),
}));

const MIGRATION_DIR = path.join(ROOT, "supabase/migrations");
const MIGRATION_SQL = readdirSync(MIGRATION_DIR)
  .filter((f) => f.endsWith(".sql"))
  .map((f) => readFileSync(path.join(MIGRATION_DIR, f), "utf8"))
  .join("\n");

function parseSqlFunctions(sql: string): Array<{ name: string; params: string }> {
  return [
    ...sql.matchAll(/create or replace function public\.(\w+)\s*\(([\s\S]*?)\)\s*returns/gi),
  ].map((m) => ({ name: m[1], params: m[2] }));
}

const SQL_FUNCTIONS = parseSqlFunctions(MIGRATION_SQL);

const TTL_AUTHORITY = "issue_new_client_waitlist_invitation";

const MIGRATION_FILES = readdirSync(MIGRATION_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(path.join(MIGRATION_DIR, f), "utf8"));

function latestBodyOf(name: string): string {
  let found: string | null = null;
  for (const sql of MIGRATION_FILES) {
    const marker = `create or replace function public.${name}`;
    let from = sql.indexOf(marker);
    while (from !== -1) {
      const next = sql.indexOf("create or replace function public.", from + marker.length);
      found = sql.slice(from, next === -1 ? undefined : next);
      from = sql.indexOf(marker, from + marker.length);
    }
  }
  expect(found, `no definition of ${name} found in the migrations`).not.toBeNull();
  return found!;
}

type TtlGuard = { min: number; max: number };

function ttlGuardFrom(body: string): TtlGuard | null {
  const m = body.match(/v_ttl\s*<\s*(\d+)\s*or\s*v_ttl\s*>\s*(\d+)/i);
  return m ? { min: Number(m[1]), max: Number(m[2]) } : null;
}

function ttlGuardOf(name: string): TtlGuard | null {
  return ttlGuardFrom(latestBodyOf(name));
}

describe("the SQL declaration parser the census depends on", () => {
  it("survives a parenthesised parameter type", () => {
    const fns = parseSqlFunctions(`
      create or replace function public.some_future_command(
        p_amount    numeric(10,2),
        p_ttl_hours integer default 72
      )
      returns text
    `);
    expect(fns.map((f) => f.name)).toContain("some_future_command");
    expect(fns[0].params, "the whole parameter list, not just up to the first )").toContain(
      "p_ttl_hours",
    );
  });

  it("finds the real commands it is pointed at", () => {
    const names = SQL_FUNCTIONS.map((f) => f.name);
    expect(names).toContain("admit_new_client_waitlist_entry");
    expect(names).toContain("issue_new_client_waitlist_invitation");
    expect(names.length, "the migration tree parsed to almost nothing").toBeGreaterThan(100);
  });
});

describe("the window a recipient actually gets", () => {
  it("is 48 hours", () => {
    expect(WAIT_INVITATION_TTL_HOURS).toBe(48);
  });

  it("IS ACCEPTED BY THE DATABASE COMMAND THAT ENFORCES THE BOUND", () => {
    const guard = ttlGuardOf(TTL_AUTHORITY);
    expect(
      guard,
      `no TTL guard found in ${TTL_AUTHORITY} — the assertion below would be vacuous`,
    ).not.toBeNull();
    expect(WAIT_INVITATION_TTL_HOURS).toBeGreaterThanOrEqual(guard!.min);
    expect(WAIT_INVITATION_TTL_HOURS).toBeLessThanOrEqual(guard!.max);
  });

  it("the command it derives from is the one BOTH application paths reach", () => {
    expect(latestBodyOf("admit_new_client_waitlist_entry")).toContain(
      "public.issue_scoped_new_client_waitlist_invitation(",
    );
    expect(latestBodyOf("issue_scoped_new_client_waitlist_invitation")).toContain(
      "public.issue_new_client_waitlist_invitation(",
    );
    expect(ttlGuardOf("issue_scoped_new_client_waitlist_invitation")).toBeNull();
  });

  it("ANTI-VACUITY — the guard parser can actually fail to find a bound", () => {
    expect(ttlGuardFrom("if v_ttl < 3 or v_ttl > 99 then")).toEqual({ min: 3, max: 99 });
    expect(ttlGuardFrom("if v_ttl is null then")).toBeNull();
  });

  it("A NARROWER DATABASE BOUND WOULD TURN THIS RED", () => {
    const narrowed = ttlGuardFrom("if v_ttl < 1 or v_ttl > 24 then")!;
    expect(WAIT_INVITATION_TTL_HOURS).toBeGreaterThan(narrowed.max);
  });

  it("is FIXED — the module offers no presets, no custom value and no default", () => {
    const mod = invitationWindow as unknown as Record<string, unknown>;
    expect(Object.keys(mod).sort()).toEqual(["WAIT_INVITATION_TTL_HOURS"]);
    expect(mod.TTL_HOURS_MIN, "a copied bound is a fake second authority").toBeUndefined();
    expect(mod.TTL_HOURS_MAX, "a copied bound is a fake second authority").toBeUndefined();
    expect(mod.TTL_PRESETS, "presets are a chooser").toBeUndefined();
    expect(mod.TTL_HOURS_DEFAULT, "a default implies alternatives").toBeUndefined();
    expect(mod.ttlBoundLabel, "the custom field's help text").toBeUndefined();
  });

  it("A FRESH DRAFT CANNOT EXPRESS A WINDOW AT ALL", () => {
    expect(Object.keys(emptyDraft()).sort()).toEqual([
      "allowedWeekdays",
      "serviceId",
      "windowDays",
    ]);
    expect("expiresInHours" in emptyDraft()).toBe(false);
  });

  it("PRACTITIONER FORM DATA CANNOT CHOOSE A TTL — the parser ignores one entirely", () => {
    const form = new FormData();
    form.set(COMPOSER_FIELD_NAMES.entryId, "e1");
    form.set(COMPOSER_FIELD_NAMES.serviceId, "s1");
    form.set(COMPOSER_FIELD_NAMES.windowDays, "14");
    form.set(COMPOSER_FIELD_NAMES.allowedDaysPreset, "every");
    form.set("expires_in_hours", "168");
    form.set("expires_in_hours_custom", "167");

    const parsed = inviteSubmissionFromFormData(form);
    expect(parsed.ok, "the fixture must parse, or the assertion below is vacuous").toBe(true);
    if (!parsed.ok) throw new Error("unreachable");
    const submission = parsed.submission as unknown as Record<string, unknown>;
    expect(submission.expiresInHours, "a forged TTL reached the submission").toBeUndefined();
    expect("expiresInHours" in submission).toBe(false);
    expect(Object.keys(submission).sort()).toEqual([
      "allowedWeekdays",
      "beyondEstimate",
      "entryId",
      "serviceId",
      "windowDays",
    ]);
  });

  it("the retired field names are not known to the composer's vocabulary", () => {
    const names = Object.values(COMPOSER_FIELD_NAMES);
    expect(names).not.toContain("expires_in_hours");
    expect(names).not.toContain("expires_in_hours_custom");
  });
});

describe("CENSUS — the database's own default can never decide the window", () => {
  const commandsTakingTtl = new Set(
    SQL_FUNCTIONS.filter((f) => f.params.includes("p_ttl_hours")).map((f) => f.name),
  );

  function rpcArgs(code: string, at: number): string | null {
    const gap = code.slice(at, code.indexOf("{", at) === -1 ? at : code.indexOf("{", at));
    if (!/^\s*,\s*$/.test(gap)) return null;
    const open = code.indexOf("{", at);
    let depth = 0;
    for (let i = open; i < code.length; i += 1) {
      if (code[i] === "{") depth += 1;
      else if (code[i] === "}") {
        depth -= 1;
        if (depth === 0) return code.slice(open, i + 1);
      }
    }
    return null;
  }

  const callSites = TS_SOURCES.flatMap(({ file, code }) =>
    [...code.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)]
      .filter((m) => commandsTakingTtl.has(m[1]))
      .map((m) => ({
        file,
        command: m[1],
        args: rpcArgs(code, (m.index ?? 0) + m[0].length),
      })),
  );

  it("derives a non-empty command set from the migrations", () => {
    expect(commandsTakingTtl.size).toBeGreaterThan(0);
    expect(commandsTakingTtl).toContain("admit_new_client_waitlist_entry");
  });

  it("finds the call sites at all — the census is not scanning an empty set", () => {
    expect(callSites.length).toBeGreaterThan(0);
  });

  it("can read every call site's arguments", () => {
    for (const { file, command, args } of callSites) {
      expect(
        args,
        `${file} -> ${command}: arguments are not an inline object literal, so this census cannot verify them`,
      ).not.toBeNull();
    }
  });

  it("passes p_ttl_hours explicitly at EVERY call to a command that takes one", () => {
    for (const { file, command, args } of callSites) {
      expect(args ?? "", `${file} -> ${command}`).toMatch(/\bp_ttl_hours\s*:/);
    }
  });

  it("states no numeric fallback of its own at any call site", () => {
    for (const { file, command, args } of callSites) {
      const where = `${file} -> ${command}`;
      expect(args ?? "", where).not.toMatch(/p_ttl_hours\s*:[^,}]*\?\?\s*\d/);
      expect(args ?? "", where).not.toMatch(/p_ttl_hours\s*:\s*\d/);
    }
  });

  it("ANTI-VACUITY — there really IS a database default for a missing argument to hit", () => {
    const INVITATION_COMMANDS = [
      "issue_new_client_waitlist_invitation",
      "issue_scoped_new_client_waitlist_invitation",
      "admit_new_client_waitlist_entry",
    ];
    const declared = SQL_FUNCTIONS.flatMap((f) => {
      if (!INVITATION_COMMANDS.includes(f.name)) return [];
      const m = f.params.match(/p_ttl_hours\s+integer\s+default\s+(\d+)/);
      return m ? [{ name: f.name, value: Number(m[1]) }] : [];
    });

    expect(declared.length, "no invitation command declares a TTL default").toBeGreaterThan(
      0,
    );
    for (const { name, value } of declared) {
      expect(Number.isInteger(value), `${name} declares an integer default`).toBe(true);
    }
  });

  it("CENSUS — SQL callers pass the argument too, not just TypeScript", () => {
    const paramCount = (params: string): number => {
      let depth = 0;
      let n = 1;
      for (const ch of params) {
        if (ch === "(" || ch === "[") depth += 1;
        else if (ch === ")" || ch === "]") depth -= 1;
        else if (ch === "," && depth === 0) n += 1;
      }
      return params.trim() === "" ? 0 : n;
    };

    const ttlCommands = SQL_FUNCTIONS.filter((f) => f.params.includes("p_ttl_hours"));
    expect(ttlCommands.length).toBeGreaterThan(0);

    let callsChecked = 0;
    const lastDeclaration = new Map(SQL_FUNCTIONS.map((f) => [f.name, f.params]));
    for (const cmd of ttlCommands) {
      const declaredArity = paramCount(lastDeclaration.get(cmd.name) ?? cmd.params);
      const callRe = new RegExp(`public\\.${cmd.name}\\s*\\(`, "g");
      for (const m of MIGRATION_SQL.matchAll(callRe)) {
        const at = m.index ?? 0;
        const before = MIGRATION_SQL.slice(Math.max(0, at - 60), at).toLowerCase();
        if (before.includes("function")) continue;
        if (before.includes("regprocedure")) continue;

        const open = at + m[0].length - 1;
        let depth = 0;
        let close = -1;
        for (let i = open; i < MIGRATION_SQL.length; i += 1) {
          if (MIGRATION_SQL[i] === "(") depth += 1;
          else if (MIGRATION_SQL[i] === ")") {
            depth -= 1;
            if (depth === 0) {
              close = i;
              break;
            }
          }
        }
        expect(close, `unbalanced call to ${cmd.name}`).toBeGreaterThan(open);
        const args = MIGRATION_SQL.slice(open + 1, close);
        callsChecked += 1;
        expect(
          paramCount(args),
          `${cmd.name} called with fewer arguments than it declares -- the TTL would fall back to the database default`,
        ).toBe(declaredArity);
      }
    }

    expect(callsChecked, "no SQL-to-SQL call sites were examined").toBeGreaterThan(0);
  });
});

describe("CENSUS — the window is supplied once, and chosen nowhere", () => {
  const OWNER = "lib/waitlist/invitation-window.ts";
  const ADAPTER = "lib/waitlist/invite-to-book-adapter.ts";
  const COMPOSER = "components/waitlist/invite-composer.tsx";
  const DRAFT = "lib/waitlist/b4-invitation-draft.ts";
  const ACTION = "app/(app)/settings/waitlist/invite-actions.ts";
  const DORMANT = "lib/booking/waitlist-invitation.ts";

  it("reads the files it censuses", () => {
    for (const f of [OWNER, ADAPTER, COMPOSER, DRAFT, ACTION, DORMANT]) {
      expect(
        TS_SOURCES.some((s) => s.file === f),
        `${f} not found — the census would pass vacuously`,
      ).toBe(true);
    }
  });

  it("ISSUANCE USES THE CANONICAL CONSTANT, at every call that supplies a window", () => {
    for (const f of [ADAPTER, DORMANT]) {
      const code = TS_SOURCES.find((s) => s.file === f)!.code;
      expect(code, `${f} must supply the window`).toMatch(
        /p_ttl_hours:\s*WAIT_INVITATION_TTL_HOURS/,
      );
      expect(code, `${f} must not name a number`).not.toMatch(/p_ttl_hours:\s*\d/);
      expect(code, `${f} must not take one from its caller`).not.toMatch(
        /p_ttl_hours:\s*[a-zA-Z_$][\w$.]*\s*\?\?/,
      );
    }
  });

  it("NO SURFACE ACCEPTS A WINDOW — the field is gone from every layer", () => {
    for (const f of [COMPOSER, DRAFT, ACTION, ADAPTER]) {
      const code = TS_SOURCES.find((s) => s.file === f)!.code;
      expect(code, `${f} still reads a submitted window`).not.toMatch(/\bexpiresInHours\b/);
    }
    const dormant = TS_SOURCES.find((s) => s.file === DORMANT)!.code;
    expect(dormant, "the dormant path still takes a ttl argument").not.toMatch(/\bttlHours\b/);
  });

  it("NO EXPIRY CONTROL RENDERS — the composer has no selector and no custom field", () => {
    const composer = TS_SOURCES.find((s) => s.file === COMPOSER)!.code;
    for (const marker of [
      "composer-expiry-hours",
      "composer-expiry-custom",
      "Invitation expires",
      "TTL_PRESETS",
      "ttlBoundLabel",
      "expires_in_hours",
    ]) {
      expect(composer, `the composer still carries ${marker}`).not.toContain(marker);
    }
  });

  it("ANTI-VACUITY — these absence checks could actually fail", () => {
    const sample = [
      'data-testid="composer-expiry-hours"',
      'title="Invitation expires"',
      "p_ttl_hours: input.expiresInHours,",
      "p_ttl_hours: input.ttlHours ?? TTL_HOURS_DEFAULT,",
    ].join("\n");
    expect(sample).toContain("composer-expiry-hours");
    expect(sample).toContain("Invitation expires");
    expect(sample).toMatch(/\bexpiresInHours\b/);
    expect(sample).toMatch(/\bttlHours\b/);
    expect(sample).toMatch(/p_ttl_hours:\s*[a-zA-Z_$][\w$.]*\s*\?\?/);
  });

  it("NEGATIVE CONTROL — no module outside the owner writes the window as a literal", () => {
    for (const { file, code } of TS_SOURCES) {
      if (file === OWNER) continue;
      expect(code, file).not.toMatch(/p_ttl_hours:\s*\d/);
    }
  });
});
