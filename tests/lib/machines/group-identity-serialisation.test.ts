import { readFileSync } from "node:fs";
import nodePath from "node:path";

import { describe, expect, it } from "vitest";

const read = (rel: string) =>
  readFileSync(nodePath.resolve(__dirname, "../../..", rel), "utf8");

const QUERIES = read("lib/machines/machine-queries.ts");
const BLOCK_ACTIONS = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
);
const MIGRATION = read(
  "supabase/migrations/0223_machine_inventory_and_setup_readings.sql",
);

function slice(src: string, from: string, to: string): string {
  const at = src.indexOf(from);
  expect(at, `anchor not found: ${from}`).toBeGreaterThan(-1);
  const end = src.indexOf(to, at);
  expect(end, `terminator not found after ${from}`).toBeGreaterThan(at);
  return src.slice(at, end);
}

describe("the JSONB door is never sent a null identity", () => {
  const SITES: Array<[string, string]> = [
    [
      "recordSetupSubmission",
      slice(QUERIES, "p_groups: input.groups.map((g) => ({", "channels: g.channels,"),
    ],
    [
      "the initial save in block-actions",
      slice(
        BLOCK_ACTIONS,
        "p_setup_groups: setupGroups.map((g) => ({",
        "channels: g.channels,",
      ),
    ],
  ];

  for (const [name, body] of SITES) {
    it(`${name} emits ONE of the two keys, by spreading`, () => {
      expect(body).toMatch(
        /\.\.\.\(g\.groupKey === null\s*\?\s*\{ new_group_ref: g\.newGroupRef \}\s*:\s*\{ group_key: g\.groupKey \}\),/,
      );
    });

    it(`${name} does NOT emit a bare group_key`, () => {
      expect(
        body,
        "a bare group_key reaches the command, so a new group sends a JSON null",
      ).not.toMatch(/^\s*group_key: g\.groupKey,$/m);
      expect(body).not.toMatch(/^\s*new_group_ref: g\.newGroupRef,$/m);
    });
  }

  it("and the command it feeds really does test PRESENCE, not emptiness", () => {
    expect(MIGRATION).toContain(
      "where (g.value ? 'group_key') = (g.value ? 'new_group_ref')",
    );
  });
});

describe("the TEXT door is sent both parameters, one of them null", () => {
  it("recordSetupGroup passes the pair straight through", () => {
    const body = slice(
      QUERIES,
      'db.rpc("record_treatment_setup_group", {',
      "p_channels: input.channels,",
    );
    expect(body).toMatch(/p_group_key: input\.groupKey,/);
    expect(body).toMatch(/p_new_group_ref: input\.newGroupRef,/);
  });

  it("and the command it feeds really does test EMPTINESS, not presence", () => {
    expect(MIGRATION).toMatch(
      /\(btrim\(coalesce\(p_group_key, ''\)\) <> ''\)\s*\n?\s*=\s*\(btrim\(coalesce\(p_new_group_ref, ''\)\) <> ''\)/,
    );
  });
});

describe("there is no FOURTH site", () => {
  it("nothing else in the application names either key", () => {
    const FILES = [
      "lib/machines/machine-queries.ts",
      "lib/machines/setting-groups.ts",
      "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
      "app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts",
      "components/machines/machine-reading-entry.tsx",
      "components/machines/machine-first-setup-panel.tsx",
      "components/machines/machine-first-setup-connected.tsx",
    ];
    const emitters = FILES.filter((f) => {
      const src = read(f)
        // Comments discuss both keys at length, and a prose mention is not a
        // serialisation site.
        .replace(/^\s*(\/\/|\*|\/\*).*$/gm, " ");
      return /new_group_ref|group_key:/.test(src);
    });
    expect(emitters.sort()).toEqual(
      [
        "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
        "lib/machines/machine-queries.ts",
      ].sort(),
    );
  });
});
