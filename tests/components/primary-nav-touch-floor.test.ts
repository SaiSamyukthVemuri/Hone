import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// F31-03, DESIGN.md LAW 5: the desktop primary nav also shows on a 1024px touch tablet, where its links were about
// 36px tall. They reach 44px where the pointer is coarse and keep their compact height under a fine pointer.
const source = readFileSync(join(process.cwd(), "app/(app)/PrimaryNavLink.tsx"), "utf8");

function navLinkBase(): string {
  const m = source.match(/const NAV_LINK_BASE = "([^"]+)";/);
  expect(m, "NAV_LINK_BASE is a single string literal").not.toBeNull();
  return m![1];
}

describe("primary nav links meet the touch floor", () => {
  it("are at least 44px tall on a coarse pointer", () => {
    const classes = navLinkBase().split(/\s+/);
    expect(classes).toContain("min-h-11");
    expect(classes).toContain("inline-flex");
    expect(classes).toContain("items-center");
  });

  it("keep the compact height under a fine pointer", () => {
    expect(navLinkBase().split(/\s+/)).toContain("pointer-fine:min-h-0");
  });

  it("every link, current or idle, carries the base", () => {
    expect(source).toMatch(/className=\{cx\(NAV_LINK_BASE, /);
  });
});
