import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { check, firstAcquisitionOrder, type ActionResult, type Program, type Tx } from "./lock-model";
import { sqlFirstAcquisitionOrder } from "./sql-lock-order";
import {
  INITIAL,
  INVARIANTS,
  MODELED_TABLES,
  admit,
  decline,
  insertInvitation,
  redeem,
  release,
  replace,
  replace0363,
} from "./waitlist-invitation-locks.model";

const insertBlindly = (tx: Tx) => {
  insertInvitation(tx, "mutant:new", "E", "X", tx.locals.old ?? null);
};

const swap = (program: Program, label: string, run: (tx: Tx) => ActionResult): Program => ({
  ...program,
  steps: program.steps.map((s) => (s.kind === "act" && s.label === label ? { ...s, run } : s)),
});

const without = (program: Program, prefix: string): Program => ({
  ...program,
  steps: program.steps.filter((s) => !s.label.startsWith(prefix)),
});

const CURRENT: Program[] = [
  redeem("I"),
  replace("E", "I"),
  replace("E", "I", "replace#2"),
  decline("I"),
  release("E"),
  admit("E2"),
];

function groups(programs: Program[], size: number): Program[][] {
  if (size === 0) return [[]];
  return programs.flatMap((p, i) => groups(programs.slice(i + 1), size - 1).map((rest) => [p, ...rest]));
}

const scenarios = groups(CURRENT, 3).filter(
  (s) => !s.some((p) => p.name === "replace#2") || s.some((p) => p.name === "replace"),
);

describe("waitlist invitation commands: every interleaving", () => {
  it.each(scenarios.map((s) => [s.map((p) => p.name).join(" + "), s] as const))("%s", (_name, programs) => {
    const result = check(programs, INITIAL, INVARIANTS);
    expect(result.violation, result.violation?.trace.join("\n")).toBeNull();
  });
});

describe("the commands can still succeed, so a green run is not vacuous", () => {
  const outcomesOf = (programs: Program[]) => check(programs, INITIAL, INVARIANTS).outcomes;

  it("a replace on its own replaces", () => {
    expect(outcomesOf([replace("E", "I")])).toEqual(new Set(["replaced"]));
  });

  it("a redemption and a replace each win in some order, and the loser is refused", () => {
    expect(outcomesOf([redeem("I"), replace("E", "I")])).toEqual(
      new Set(["redeemed | invitation_redeemed", "not_live | replaced"]),
    );
  });

  it("of two replaces of the same invitation, exactly one replaces", () => {
    expect(outcomesOf([replace("E", "I"), replace("E", "I", "replace#2")])).toEqual(
      new Set(["replaced | state_changed", "state_changed | replaced"]),
    );
  });
});

describe("the model catches the bugs it exists for", () => {
  it("replays the #1681 deadlock: replace as of 0363 against a redemption", () => {
    const result = check([redeem("I"), replace0363("E", "I")], INITIAL, INVARIANTS);
    expect(result.violation?.invariant).toBe("no deadlock (wait-for cycle redeem(I) -> replace@0363)");
    const trace = result.violation!.trace;
    expect(trace.filter((s) => s.startsWith("redeem(I)")).at(-1)).toMatch(/holds studio_waitlist_admission_rounds:X$/);
    expect(trace.filter((s) => s.includes("holds new_client_waitlist_invitations:I"))).toEqual([
      "replace@0363: release: lock the live invitation -> holds new_client_waitlist_invitations:I",
    ]);
  });

  it("an issue that skips the already-invited check is caught", () => {
    const mutant = without(swap(replace("E", "I"), "issue: insert the new invitation", insertBlindly), "release:");
    const result = check([mutant], INITIAL, INVARIANTS);
    expect(result.violation?.invariant).toBe("an entry has at most one live invitation");
  });

  it("a replace that ignores redemption is caught", () => {
    let mutant = swap(replace("E", "I"), "re-read under the locks", (tx) => {
      tx.locals.old = "I";
    });
    mutant = swap(mutant, "release: stamp released", (tx) => {
      if (tx.read("inv:I:state") === "live") tx.write("inv:I:state", "released");
    });
    mutant = swap(mutant, "issue: insert the new invitation", insertBlindly);
    const result = check([redeem("I"), mutant], INITIAL, INVARIANTS);
    expect(result.violation?.invariant).toBe("a redeemed invitation is never replaced");
  });
});

describe("the model takes locks in the order the SQL does", () => {
  const cases: [Program, string, string?][] = [
    [redeem("I"), "redeem_new_client_waitlist_invitation_verified"],
    [replace("E", "I"), "replace_waitlist_invitation"],
    [replace0363("E", "I"), "replace_waitlist_invitation", "0363_waitlist_batch_and_replace.sql"],
    [decline("I"), "decline_new_client_waitlist_invitation"],
    [release("E"), "release_new_client_waitlist_entry"],
    [admit("E2"), "admit_new_client_waitlist_entry"],
  ];
  it.each(cases.map(([p, fn, through]) => [`${p.name} = ${fn}${through ? ` through ${through}` : ""}`, p, fn, through] as const))(
    "%s",
    (_name, program, fn, through) => {
      const sql = sqlFirstAcquisitionOrder(fn, { tables: MODELED_TABLES, throughFile: through });
      expect(firstAcquisitionOrder(program), `model vs ${sql.file}`).toEqual(sql.order);
    },
  );
});

describe("the SQL reader never borrows the next function's body (Codex P2 on #2001)", () => {
  // Codex's example: a covered function with a single-quoted body and no locks, followed by an
  // unrelated dollar-quoted helper that locks entries then invitations. A reader that scans past the
  // first definition's end would hand the helper's body to the covered function and report the
  // expected release lock order. The reader must refuse instead.
  const MIGRATION = `create or replace function public.release_new_client_waitlist_entry(p_entry uuid) returns void
language sql as 'select 1';

create or replace function public.unrelated_helper(p_entry uuid) returns void
language plpgsql as $$
begin
  perform 1 from public.new_client_waitlist_entries where id = p_entry for update;
  perform 1 from public.new_client_waitlist_invitations where entry_id = p_entry for update;
end
$$;
`;

  it("a single-quoted covered function followed by a dollar-quoted helper is refused as unparseable", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lock-order-reader-"));
    try {
      writeFileSync(path.join(dir, "0001_fixture.sql"), MIGRATION);
      expect(() =>
        sqlFirstAcquisitionOrder("release_new_client_waitlist_entry", { tables: MODELED_TABLES, migrationsDir: dir }),
      ).toThrow("a migration defines public.release_new_client_waitlist_entry in a form this reader cannot parse");
      // The helper itself still parses, so the refusal is about the covered function, not the file.
      expect(
        sqlFirstAcquisitionOrder("unrelated_helper", { tables: MODELED_TABLES, migrationsDir: dir }).order.length,
      ).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
