import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { FOOTER_GROUPS } from "@/lib/marketing/content";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const SKIP_LINK = "app/_components/marketing/SkipLink.tsx";
const POLICY_LAYOUT = "app/_components/PolicyLayout.tsx";
const SITE_FOOTER = "app/_components/marketing/SiteFooter.tsx";
const BOOK_ROUTE = "app/book/[slug]/page.tsx";

const codeOnly = (source: string) =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");

function shellPages(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory() && !entry.name.startsWith("(")) walk(rel);
      else if (entry.name === "page.tsx" && read(rel).includes("<SiteHeader")) {
        out.push(rel);
      }
    }
  };
  walk("app");
  return out.sort();
}

function skipLinkTargetId(): string {
  const code = codeOnly(read(SKIP_LINK));
  const m = code.match(/href="#([A-Za-z0-9_-]+)"/);
  expect(m, `${SKIP_LINK}: no href="#..." found`).not.toBeNull();
  return m![1];
}

function mainTargetIds(rel: string): string[] {
  const code = codeOnly(read(rel));
  return [...code.matchAll(/<main[^>]*\sid="([A-Za-z0-9_-]+)"/g)].map((m) => m[1]);
}

describe("the comment stripper itself", () => {
  it("keeps code and drops prose", () => {
    const raw = read(SKIP_LINK);
    const code = codeOnly(raw);
    expect(code).toContain('href="#');
    expect(raw).toContain("would look");
    expect(code).not.toContain("would look");
  });
});

describe("1 + 2: the skip link exists once, and names the canonical target", () => {
  it("the component renders exactly ONE bypass anchor", () => {
    const code = codeOnly(read(SKIP_LINK));
    expect(code.match(/export function SkipLink/g) ?? []).toHaveLength(1);
    const anchors = code.match(/<a\s[^>]*href="#/g) ?? [];
    expect(anchors, `SkipLink renders ${anchors.length} bypass anchors`).toHaveLength(1);
  });

  it("it points at a fragment, via a plain anchor", () => {
    const code = codeOnly(read(SKIP_LINK));
    expect(skipLinkTargetId().length).toBeGreaterThan(0);
    expect(code).not.toContain('from "next/link"');
    expect(code).toMatch(/<a\s/);
  });

  it("it stays reachable: sr-only but never removed from the tab order", () => {
    const code = codeOnly(read(SKIP_LINK));
    expect(code).toContain("sr-only");
    expect(code).toContain("focus:not-sr-only");
    expect(code).toContain("print:hidden");
    expect(code.replace(/\bprint:hidden\b/g, "")).not.toMatch(/\bhidden\b/);
    expect(code).not.toContain("display:none");
    expect(code).not.toContain("visibility:hidden");
  });

  it("every shell page renders it exactly once", () => {
    const pages = shellPages();
    expect(pages.length, "no shell pages found — vacuous").toBeGreaterThanOrEqual(10);
    for (const rel of pages) {
      const uses = codeOnly(read(rel)).match(/<SkipLink\s*\/>/g) ?? [];
      expect(uses, `${rel} renders ${uses.length} SkipLink(s)`).toHaveLength(1);
    }
  });

  it("the policy shell renders it exactly once", () => {
    const uses = codeOnly(read(POLICY_LAYOUT)).match(/<SkipLink\s*\/>/g) ?? [];
    expect(uses).toHaveLength(1);
  });
});

describe("3 + 6: the pair is bound — renaming either side is RED", () => {
  const target = skipLinkTargetId();

  it("every shell page declares exactly one main with the link's own id", () => {
    for (const rel of shellPages()) {
      const ids = mainTargetIds(rel);
      expect(ids, `${rel} declares ${ids.length} <main id=...>`).toHaveLength(1);
      expect(
        ids[0],
        `${rel} targets "${ids[0]}" but the skip link points at "${target}"`,
      ).toBe(target);
    }
  });

  it("the app shell renders it once and AppMain declares the matching target", () => {
    const uses = codeOnly(read("app/(app)/layout.tsx")).match(/<SkipLink\s*\/>/g) ?? [];
    expect(uses).toHaveLength(1);
    const ids = mainTargetIds("app/(app)/AppMain.tsx");
    expect(ids).toHaveLength(1);
    expect(ids[0]).toBe(target);
  });

  it("the policy shell declares exactly one, and it matches too", () => {
    const ids = mainTargetIds(POLICY_LAYOUT);
    expect(ids).toHaveLength(1);
    expect(ids[0]).toBe(target);
  });

  it("no shell page declares a SECOND main", () => {
    for (const rel of shellPages()) {
      const mains = codeOnly(read(rel)).match(/<main[\s>]/g) ?? [];
      expect(mains, `${rel} has ${mains.length} <main> elements`).toHaveLength(1);
    }
  });
});

describe("1 (boundary): 'where required' is a real boundary, not everywhere", () => {
  it("the book route has no skip link and no canonical target", () => {
    const code = codeOnly(read(BOOK_ROUTE));
    expect(code).not.toContain("<SkipLink");
    expect(mainTargetIds(BOOK_ROUTE)).toHaveLength(0);
  });

  it("neither shared header smuggles the link back in", () => {
    for (const rel of [
      "app/_components/marketing/SiteHeader.tsx",
      "app/_components/MarketingHeader.tsx",
    ]) {
      expect(codeOnly(read(rel)), `${rel} renders SkipLink`).not.toContain(
        "<SkipLink",
      );
    }
  });
});

describe("4: the policy shell's landmark hierarchy", () => {
  const code = codeOnly(read(POLICY_LAYOUT));

    it("main holds the content, not the whole page", () => {
      expect(code.match(/<main[\s>]/g) ?? []).toHaveLength(1);
    });

    it("the policy article is BETWEEN the mains, not merely nearby", () => {
      const openAt = code.indexOf("<main");
      const closeAt = code.indexOf("</main>");
      const articleAt = code.indexOf("<article");
      expect(openAt, "no <main>").toBeGreaterThan(-1);
      expect(closeAt, "no </main>").toBeGreaterThan(-1);
      expect(articleAt, "no <article> to contain").toBeGreaterThan(-1);
      expect(openAt, "<main> must open before </main>").toBeLessThan(closeAt);
      expect(articleAt, "the article must open AFTER <main>").toBeGreaterThan(openAt);
      expect(articleAt, "the article must open BEFORE </main>").toBeLessThan(closeAt);
    });

  it("the site header is OUTSIDE main", () => {
    const mainAt = code.indexOf("<main");
    const headerAt = code.indexOf("<SiteHeader");
    expect(headerAt).toBeGreaterThan(-1);
    expect(headerAt, "header must precede <main>").toBeLessThan(mainAt);
  });

  it("the site footer is OUTSIDE main", () => {
    const closeAt = code.indexOf("</main>");
    const footerAt = code.indexOf("<SiteFooter");
    expect(closeAt).toBeGreaterThan(-1);
    expect(footerAt, "footer must follow </main>").toBeGreaterThan(closeAt);
  });

    it("the skip link precedes the header it exists to bypass", () => {
      const skipAt = code.indexOf("<SkipLink");
      const headerAt = code.indexOf("<SiteHeader");
      expect(skipAt).toBeGreaterThan(-1);
      expect(skipAt).toBeLessThan(headerAt);
    });

    it("EVERY shell page puts the skip link before its header, not merely on the page", () => {
      const pages = shellPages();
      expect(pages.length, "no shell pages found — vacuous").toBeGreaterThanOrEqual(10);
      const wrong: string[] = [];
      for (const rel of pages) {
        const src = codeOnly(read(rel));
        const skipAt = src.indexOf("<SkipLink");
        const headerAt = src.search(/<(SiteHeader|MarketingHeader)\b/);
        if (skipAt < 0) {
          wrong.push(`${rel}: renders no SkipLink`);
          continue;
        }
        if (headerAt < 0) continue;
        if (skipAt > headerAt) {
          wrong.push(`${rel}: SkipLink at ${skipAt} comes AFTER the header at ${headerAt}`);
        }
      }
      expect(
        wrong,
        "a shell page renders the skip link after its header, so the first Tab " +
          "still enters the navigation it exists to skip",
      ).toEqual([]);
    });
});

describe("5: footer navigation groups keep accessible names", () => {
  const code = codeOnly(read(SITE_FOOTER));

  it("each group is a nav that carries an accessible name", () => {
    const navOpen = code.match(/<nav\b[\s\S]*?>/);
    expect(navOpen, "no <nav> in the footer").not.toBeNull();
    expect(
      /aria-label=|aria-labelledby=/.test(navOpen![0]),
      "footer group nav has no accessible name",
    ).toBe(true);
  });

  it("an aria-labelledby reference actually resolves, in EITHER syntax", () => {
    const tpl = [...code.matchAll(/aria-labelledby=\{`([^`]+)`\}/g)].map((m) => m[1]);
    const stat = [...code.matchAll(/aria-labelledby="([^"]+)"/g)].map((m) => m[1]);

    if (tpl.length === 0 && stat.length === 0) {
      expect(
        code,
        "no aria-labelledby found, so aria-label must be the technique in use",
      ).toMatch(/aria-label=/);
      return;
    }

    for (const expr of tpl) {
      expect(
        code,
        `aria-labelledby=\`${expr}\` has no element declaring that id`,
      ).toContain(`id={\`${expr}\`}`);
    }
    for (const id of stat) {
      const declared = code.includes(`id="${id}"`) || code.includes(`id={"${id}"}`);
      expect(
        declared,
        `aria-labelledby="${id}" has no element declaring that id`,
      ).toBe(true);
    }
  });

  it("the groups are not bare divs", () => {
    expect(code).not.toMatch(/<div key=\{group\.title\}>/);
  });

  it("there are groups to label — otherwise this is vacuous", () => {
    expect(FOOTER_GROUPS.length).toBeGreaterThanOrEqual(3);
    for (const group of FOOTER_GROUPS) {
      expect(group.title.trim().length, "a group with no title cannot be named")
        .toBeGreaterThan(0);
      expect(group.links.length, `group "${group.title}" has no links`)
        .toBeGreaterThan(0);
    }
  });
});

describe("7: the skip target clears the sticky header", () => {
  const STICKY_HEADER_CLASS = "h-16";
  const REQUIRED_SCROLL_MARGIN = /\bscroll-mt-(\d+)\b/;
  const MIN_STEPS = 16;

  it("the sticky header is still the height the offset assumes", () => {
    const header = codeOnly(read("app/_components/marketing/SiteHeader.tsx"));
    expect(header, "SiteHeader is no longer sticky — re-derive this rule").toMatch(
      /sticky[\s"]/,
    );
    expect(
      header,
      `SiteHeader no longer uses ${STICKY_HEADER_CLASS}; the scroll offset below was sized for it`,
    ).toContain(STICKY_HEADER_CLASS);
  });

  it("every SiteHeader shell page offsets its main target by at least the header", () => {
    const pages = shellPages();
    expect(pages.length, "no shell pages found — vacuous").toBeGreaterThanOrEqual(10);
    const bad: string[] = [];
    for (const rel of pages) {
      const src = codeOnly(read(rel));
      const main = src.match(/<main[^>]*id="main-content"[^>]*>/)?.[0];
      if (!main) {
        bad.push(`${rel}: no <main id="main-content">`);
        continue;
      }
      const m = main.match(REQUIRED_SCROLL_MARGIN);
      if (!m) {
        bad.push(`${rel}: main target has no scroll-mt-* — it will land under the sticky header`);
        continue;
      }
      if (Number(m[1]) < MIN_STEPS) {
        bad.push(`${rel}: scroll-mt-${m[1]} is less than the ${MIN_STEPS}-step header height`);
      }
    }
    expect(
      bad,
      "a skip target does not clear the sticky header, so activating the skip " +
        "link hides the first main content beneath it",
    ).toEqual([]);
  });

  it("the policy layout is exempt because its header is not sticky", () => {
    const header = codeOnly(read("app/_components/MarketingHeader.tsx"));
    expect(
      header,
      "MarketingHeader became sticky — the policy layout now needs a scroll offset too",
    ).not.toMatch(/\bsticky\b/);
  });
});
