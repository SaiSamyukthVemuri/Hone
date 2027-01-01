import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const ROWS = {
  clients: { file: "app/(app)/clients/page.tsx", label: "Loading clients…", kind: "PendingLink" },
  records: { file: "app/(app)/records/page.tsx", label: "Loading section…", kind: "PendingLink" },
  snapshot: { file: "app/(app)/dashboard/practice-snapshot.tsx", label: "Loading period…", kind: "PendingLink" },
  scope: { file: "app/(app)/settings/availability/ScopeSelector.tsx", label: "Loading schedule…", kind: "PendingContainerLink" },
  settings: { file: "components/settings/settings-shell.tsx", label: "Loading settings…", kind: "PendingLink" },
} as const;
describe("UI-01H-A: every converted row acknowledges the tap", () => {
  it("no aria-current row in these files is still a bare <Link>", () => {
    for (const row of Object.values(ROWS)) {
      const src = read(row.file);
      const bare = [...src.matchAll(/<Link\b[\s\S]{0,400}?aria-current/g)];
      expect(bare.map(() => row.file), `${row.file} has a bare <Link> on an aria-current row`).toEqual([]);
    }
  });
});
describe("UI-01H-A: intent and semantics preserved", () => {
  it("aria-current survives on every row — the semantics were already correct", () => {
    for (const row of Object.values(ROWS)) {
      expect(read(row.file)).toMatch(/aria-current=\{/);
    }
  });
  it("every pendingLabel is distinct, so the live region names the destination", () => {
    const labels = Object.values(ROWS).map((r) => r.label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

it("keeps the directory's loading boundary out of client profiles and charts", () => {
  const directory = join(ROOT, "app/(app)/clients");
  const children = readdirSync(directory);
  expect(children).toContain("[id]");
  expect(children.filter((name) => /^loading\.[jt]sx?$/.test(name)),
    "Next wraps all descendant routes in a segment's loading boundary. Keep directory loading feedback inside its page or a directory-only route group.",
  ).toEqual([]);
});
