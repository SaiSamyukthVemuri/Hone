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

describe("the owner Business menu beside them meets it too", () => {
  const menu = readFileSync(join(process.cwd(), "app/(app)/BusinessMenu.tsx"), "utf8");
  const classesAfter = (marker: string) => {
    const at = menu.indexOf(marker);
    expect(at, marker).toBeGreaterThan(-1);
    const literal = menu.slice(at).match(/className=\{cx\(\s*"([^"]+)"/);
    expect(literal, `${marker} has a literal base class`).not.toBeNull();
    return literal![1].split(/\s+/);
  };

  it("the menu button is 44px on a coarse pointer and compact under a fine one", () => {
    const classes = classesAfter('data-testid="nav-business"');
    expect(classes).toContain("min-h-11");
    expect(classes).toContain("pointer-fine:min-h-0");
  });

  it("each menu link is 44px on a coarse pointer and keeps its 40px row under a fine one", () => {
    const classes = classesAfter("data-testid={item.testId}");
    expect(classes).toContain("min-h-11");
    expect(classes).toContain("pointer-fine:min-h-10");
  });
});
