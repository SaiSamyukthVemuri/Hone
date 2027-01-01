import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs without types
import { getMigrationState } from "../../scripts/migration-state.mjs";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";

function state({
  below = ["0301"] as unknown,
  gaps = ["0301"],
  markers = ["0301", "0303"],
  extra = [] as string[],
  pending = [] as string[],
  change = "",
  base = ["0300", "0302", "0304"],
} = {}) {
  const root = makeTmpDir("held-marker-");
  const dir = join(root, "migrations");
  const reservedDir = join(root, "markers");
  mkdirSync(dir);
  mkdirSync(reservedDir);
  for (const n of [...base, ...extra]) writeFileSync(join(dir, n + "_x.sql"), "-- fixture\n");
  for (const n of markers) {
    const path = join(reservedDir, n);
    if (change && n === "0301") {
      if (change === "dir") mkdirSync(path);
      if (change === "link") symlinkSync(join(dir, "0300_x.sql"), path);
      if (change === "contents") writeFileSync(path, "unexpected");
    } else writeFileSync(path, "");
  }
  const canonicalFile = join(root, "state.json");
  writeFileSync(canonicalFile, JSON.stringify({
    hosted_migration_max: "0302", hosted_applied_at: null, hosted_note: "fixture",
    hosted_out_of_order: [{ version: "0302", unhosted_below: gaps }],
    held_markers_below_hosted: below, reserved_unallocated_above_hosted: pending,
  }));
  return getMigrationState({ dir, canonicalFile, reservedDir });
}

describe("held markers when the hosted maximum overtakes a reservation", () => {
  it("keeps the existing claim and the newer reservation separate from a real pending migration", () => {
    const s = state();
    expect(s.invalid_reserved_declarations).toEqual([]);
    expect(s.invalid_out_of_order_declarations).toEqual([]);
    expect(s.undeclared_gaps).toEqual([]);
    expect(s.pending_migrations).toEqual(["0304"]);
    expect(s.held_markers_below_hosted).toEqual(["0301"]);
    expect(s.reserved_unallocated_above_hosted).toEqual(["0303"]);
  });

  it("keeps a claim until its file lands, then reports that version as pending", () => {
    const s = state({ below: [], markers: ["0303"], extra: ["0301"] });
    expect(s.invalid_reserved_declarations).toEqual([]);
    expect(s.invalid_out_of_order_declarations).toEqual([]);
    expect(s.held_markers_below_hosted).toEqual([]);
    expect(s.pending_migrations).toEqual(["0301", "0304"]);
  });

  it("preserves an earlier marker as well as a more recent unhosted gap", () => {
    const s = state({
      base: ["0298", "0300", "0302", "0304"],
      below: ["0299", "0301"], gaps: ["0299", "0301"], markers: ["0299", "0301", "0303"],
    });
    expect(s.invalid_reserved_declarations).toEqual([]);
    expect(s.held_markers_below_hosted).toEqual(["0299", "0301"]);
    expect(s.reserved_unallocated_above_hosted).toEqual(["0303"]);
    expect(s.pending_migrations).toEqual(["0304"]);
  });

  it("rejects a claim that is also declared applied", () => {
    const s = state({ below: ["0301"], gaps: ["0301", "0302"] });
    expect(s.invalid_out_of_order_declarations.length).toBeGreaterThan(0);
    expect(s.invalid_reserved_declarations.length).toBeGreaterThan(0);
    expect(s.held_markers_below_hosted).toEqual([]);
  });

  it.each([
    { title: "marker without a declaration", below: [] },
    { title: "declaration without a marker", markers: ["0303"] },
    { title: "no recorded gap", gaps: [] },
    { title: "repo file still has a marker", extra: ["0301"] },
    { title: "also declared above", pending: ["0301"] },
    { title: "at the maximum", below: ["0301", "0302"], markers: ["0301", "0302"] },
    { title: "above the maximum", below: ["0301", "0303"] },
    { title: "same number twice", below: ["0301", "0301"] },
    { title: "unsorted", base: ["0298", "0300", "0302", "0304"], below: ["0301", "0299"],
      markers: ["0299", "0301"], gaps: ["0299", "0301"] },
    { title: "a permanent skip", base: ["0157", "0300", "0302", "0304"], below: ["0158", "0301"],
      markers: ["0158", "0301"], gaps: ["0158", ...Array.from({ length: 141 }, (_, i) => String(i + 159).padStart(4, "0")), "0301"] },
    { title: "a malformed version", below: ["301"] },
    { title: "a number in place of a string", below: [301] },
    { title: "a scalar", below: "0301" },
    { title: "an explicit null", below: null },
    { title: "a directory", change: "dir" },
    { title: "a symlink", change: "link" },
    { title: "a nonempty file", change: "contents" },
  ])("rejects $title without accepting any claims", (fixture) => {
    const s = state(fixture);
    expect(s.invalid_reserved_declarations.length).toBeGreaterThan(0);
    expect(s.reserved_unallocated_above_hosted).toEqual([]);
    expect(s.held_markers_below_hosted).toEqual([]);
  });
});
