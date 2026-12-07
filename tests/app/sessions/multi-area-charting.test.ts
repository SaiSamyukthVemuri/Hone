import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const ACTIONS = read("app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts") + read("lib/sessions/area-normalize.ts");
const FORM = read("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx");
const EDITOR = read("components/multi-area-editor.tsx");
describe("MultiAreaEditor behaviour", () => {
  it("supports per-area laterality, remove, and apply-to-all", () => {
    expect(EDITOR).toMatch(/function setLaterality/);
    expect(EDITOR).toMatch(/function remove/);
    expect(EDITOR).toMatch(/function applyToAll/);
    expect(EDITOR).toMatch(/Apply this side to all/);
    expect(EDITOR).toMatch(/LATERALITY_VALUES\.map/);
  });
  it("shows the areas-treated helper copy", () => {
    expect(EDITOR).toMatch(/Areas treated with these settings/);
    expect(EDITOR).toMatch(/Select every area treated using this settings setup/);
    expect(EDITOR).toMatch(/settings block only when the treatment settings change/);
  });
});
describe("block-setup-form drives the structured areas set", () => {
  it("mounts the MultiAreaEditor bound to draft.areas + submits `areas`", () => {
    expect(FORM).toMatch(/<MultiAreaEditor/);
    expect(FORM).toMatch(/value=\{draft\.areas\}/);
    expect(FORM).toMatch(/areas: draft\.areas/);
  });
  it("renames the primary CTA to settings-block wording", () => {
    expect(FORM).toMatch(/"Add settings block"/);
    expect(FORM).toMatch(/"Edit settings block"/);
  });
  it("seeds the editor from structured rows or legacy fallback on edit", () => {
    expect(FORM).toMatch(/areas: resolveBlockAreas\(initialAreas \?\? \[\]/);
  });
});
describe("write action persists canonical rows + a safe legacy projection", () => {
  it("routes EVERY area-selection save (one, many, or zero) through the atomic RPC", () => {
    expect(ACTIONS).toMatch(/const areaRows = areaSetCheck \? areaSetCheck\.value : null/);
    expect(ACTIONS).toMatch(/p_areas: areaRows\s*\n?\s*\? areaRows\.map/);
    expect(ACTIONS).toMatch(/:\s*null,/);
  });
  it("passes an optimistic-concurrency token + maps the stale conflict", () => {
    expect(ACTIONS).toMatch(/p_expected_updated_at: input\.expectedUpdatedAt/);
    expect(ACTIONS).toMatch(/isStaleBlockVersion\(cmdErr\)/);
    expect(ACTIONS).toMatch(/changed elsewhere/);
    const MAPPER = read("lib/sessions/block-command-errors.ts");
    expect(MAPPER).toMatch(/stale_block_version/);
  });
  it("saves block + area set ATOMICALLY via the migration-0129 RPCs (no partial set)", () => {
    expect(ACTIONS).toMatch(/"create_block_with_entry"/);
    expect(ACTIONS).toMatch(/rpc\("update_block_with_entry"/);
    const MIGRATION = read("supabase/migrations/0166_session_block_electrolysis_commands.sql");
    expect(MIGRATION).toMatch(/public\.create_session_block_with_areas\(/);
    expect(MIGRATION).toMatch(/public\.update_session_block_with_areas\(/);
    expect(ACTIONS).not.toMatch(/function replaceBlockAreaSet/);
    expect(ACTIONS).not.toMatch(/\.from\("session_block_areas"\)/);
  });
});
