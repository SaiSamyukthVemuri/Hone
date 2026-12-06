import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ACTIONS = readFileSync(
  path.join(
    process.cwd(),
    "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
  ),
  "utf8",
);

const CODE = ACTIONS.replace(/^\s*(\/\/|\*|\/\*).*$/gm, " ");

const createBody = CODE.slice(
  CODE.indexOf("export async function createTreatmentAreaWithEntryAction"),
  CODE.indexOf("export type UpdateAreaWithEntryInput"),
);

describe("the block arguments are built ONCE for both commands", () => {
  it("finds the create action, so nothing below is vacuous", () => {
    expect(createBody.length).toBeGreaterThan(500);
    expect(createBody).toContain("const blockArgs = {");
  });

  it("has exactly ONE declaration of the block argument bag", () => {
    expect((createBody.match(/const blockArgs = \{/g) ?? []).length).toBe(1);
  });

  it("passes that same bag to BOTH commands", () => {
    expect(createBody).toMatch(/\.\.\.blockArgs,/);
    expect(createBody).toMatch(
      /rpc\("create_block_with_entry", blockArgs\)/,
    );
  });

  it("declares each block parameter exactly once", () => {
    for (const p of [
      "p_session_id",
      "p_client_id",
      "p_block",
      "p_energy_level",
      "p_minutes_performed",
      "p_units_of_lye",
    ]) {
      expect(
        (createBody.match(new RegExp(`${p}:`, "g")) ?? []).length,
        `${p} must be set once`,
      ).toBe(1);
    }
  });
});

describe("the UNEXECUTED command is not on the default path", () => {
  it("is taken only when there are settings to record", () => {
    expect(createBody).toMatch(
      /const withSetup\s*=\s*\n?\s*input\.initialSetup != null && input\.initialSetup\.groups\.length > 0;/,
    );
    expect(
      createBody,
      "the claim-only arm is back, and it can create a settings-less area",
    ).not.toMatch(/const withClaim/);
    const branchAt = createBody.indexOf("withSetup");
    const newAt = createBody.indexOf('"create_block_with_initial_setup_and_identity"');
    const oldAt = createBody.indexOf('"create_block_with_entry"');
    expect(newAt).toBeGreaterThan(branchAt);
    expect(oldAt).toBeGreaterThan(branchAt);
  });

  it("keeps the PROVEN command as the fallback arm", () => {
    expect(createBody).toMatch(
      /else\s*\{\s*\(\{ data: createdRows, error: cmdErr \} = await supabase\.rpc\("create_block_with_entry", blockArgs\)\);/,
    );
  });

  it("does not make the settings REQUIRED", () => {
    expect(CODE).toMatch(/initialSetup\?:\s*InitialSetupInput \| null/);
  });
});

describe("validation still precedes the write, on BOTH arms", () => {
  it("normalizes the clinical response before either command", () => {
    const checkIdx = createBody.indexOf("normalizeClinicalResponse(input)");
    expect(checkIdx).toBeGreaterThan(-1);
    for (const cmd of [
      '"create_block_with_entry"',
      '"create_block_with_initial_setup_and_identity"',
    ]) {
      expect(createBody.indexOf(cmd), `${cmd} must come after validation`).toBeGreaterThan(
        checkIdx,
      );
    }
  });

  it("resolves the probe-lot selection before either command", () => {
    const invIdx = createBody.indexOf("resolveProbeInventorySelection(");
    expect(invIdx).toBeGreaterThan(-1);
    expect(createBody.indexOf('"create_block_with_initial_setup_and_identity"')).toBeGreaterThan(
      invIdx,
    );
  });
});

describe("the settings payload keeps the rules the other write paths use", () => {
  it("sends the DERIVED rows, never the caller's", () => {
    expect(createBody).toMatch(/p_setup_groups: setupGroups\.map\(\(g\) => \(\{/);
    expect(
      createBody,
      "the caller's groups must not be mapped straight to the command",
    ).not.toMatch(/p_setup_groups: input\.initialSetup!\.groups\.map/);
    expect(createBody).toMatch(/readings: checked\.rows,/);
  });

  it("asks for an IDENTITY for every group, because on this path all are new", () => {
    expect(createBody).toMatch(
      /\.\.\.\(g\.groupKey === null\s*\?\s*\{ new_group_ref: g\.newGroupRef \}\s*:\s*\{ group_key: g\.groupKey \}\),/,
    );
    expect(
      createBody,
      "a bare group_key still reaches the command, so a new group sends a JSON null",
    ).not.toMatch(/^\s*group_key: g\.groupKey,$/m);
  });

  it("sends a value as a STRING, so a recorded zero survives JSON", () => {
    expect(createBody).toMatch(/value: String\(r\.value\.value\)/);
  });

  it("sends an absence as a REASON with no value at all", () => {
    expect(createBody).toMatch(/absence_reason: r\.value\.reason/);
  });

  it("forwards the retry key rather than minting one", () => {
    expect(createBody).toMatch(
      /p_setup_idempotency_key: withSetup\s*\?\s*input\.initialSetup!\.idempotencyKey/,
    );
    expect(createBody).not.toMatch(/randomUUID/);
  });

  it("sends the per-group channels and keys unchanged", () => {
    expect(createBody).toMatch(/group_key: g\.groupKey/);
    expect(createBody).toMatch(/channels: g\.channels/);
  });
});

describe("both command result shapes are read, not assumed", () => {
  it("handles the table-returning command AND the jsonb-returning one", () => {
    expect(createBody).toMatch(
      /const asRow = Array\.isArray\(createdRows\)\s*\n?\s*\?\s*\(createdRows\[0\]/,
    );
    expect(createBody).toMatch(/const createdBlockId = asRow\?\.block_id/);
    expect(createBody).toMatch(
      /const setupResult = Array\.isArray\(createdRows\)\s*\n?\s*\?\s*undefined/,
    );
  });

  it("passes the settings result through WITHOUT interpreting it", () => {
    expect(createBody).toMatch(/setup: setupResult/);
    expect(createBody).not.toMatch(/setupResult\?\.\w+\s*\?\?/);
  });
});
