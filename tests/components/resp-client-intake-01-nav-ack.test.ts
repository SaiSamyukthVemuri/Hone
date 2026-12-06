import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const codeOnly = (source: string) =>
  source
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

const PROFILE = "app/(app)/clients/[id]/page.tsx";
const INTAKE = "app/(app)/clients/[id]/intake/page.tsx";
const HISTORY = "app/(app)/clients/[id]/intake/IntakeHistoryList.tsx";
const TABBAR = "components/profile-tab-bar.tsx";

const ALL = [PROFILE, INTAKE, HISTORY] as const;

const CONVERTED = [
  { file: PROFILE, href: "/sessions/new`", label: "Opening new session…", count: 1 },
  { file: PROFILE, href: "?tab=treatment`", label: "Opening consultation…", count: 1 },
  { file: PROFILE, href: "/intake`", label: "Opening intake…", count: 3 },
  { file: PROFILE, href: "/sessions/${lastTreatment.id}`", label: "Opening session…", count: 1 },
  { file: PROFILE, href: "/images`", label: "Opening treatment photos…", count: 1 },
  { file: PROFILE, href: "/edit`", label: "Opening the client editor…", count: 2 },
  { file: INTAKE, href: "/clients/${id}`", label: "Opening client…", count: 2 },
  { file: HISTORY, href: "?intake=${row.id}`", label: "Opening intake version…", count: 1 },
] as const;

describe("RESP-CLIENT-INTAKE-01: every converted control uses the shipped leaf", () => {
  for (const file of ALL) {
    it(`${file} imports the navigation primitive`, () => {
      expect(read(file)).toContain('from "@/components/pending-link"');
    });
  }

  for (const row of CONVERTED) {
    it(`${row.file} announces "${row.label}" for ${row.href}`, () => {
      const code = codeOnly(read(row.file));
      expect(code).toContain(`pendingLabel="${row.label}"`);
      const labels = code.match(
        new RegExp(`pendingLabel="${row.label}"`, "g"),
      );
      expect(labels ?? []).toHaveLength(row.count);
    });
  }

  it("every converted control is the LABEL form, never the container form", () => {
    const expected = CONVERTED.reduce((n, row) => n + row.count, 0);
    const total = ALL.map((f) => codeOnly(read(f)))
      .map((c) => (c.match(/<PendingLink\b/g) ?? []).length)
      .reduce((a, b) => a + b, 0);
    expect(total).toBe(expected);
    for (const f of ALL) {
      expect(codeOnly(read(f))).not.toContain("<PendingContainerLink");
    }
  });
});

describe("RESP-CLIENT-INTAKE-01: the two raw anchors are gone", () => {
  it("neither converted file routes an in-app URL through a raw <a>", () => {
    for (const file of [PROFILE, HISTORY]) {
      const code = codeOnly(read(file));
      const rawInternal = [
        ...code.matchAll(/<a\b[^>]*?href=\{?[`"]\/[^`"]*/g),
      ].map((m) => m[0]);
      expect(rawInternal, `${file} still has a raw internal <a>`).toEqual([]);
    }
  });

  it("the client profile keeps its ONE legitimate raw anchor — tel:", () => {
    const code = codeOnly(read(PROFILE));
    expect(code).toContain("telHref(");
    const anchors = code.match(/<a\b/g) ?? [];
    expect(anchors).toHaveLength(1);
  });

  it("both converted hrefs are preserved byte-for-byte", () => {
    expect(codeOnly(read(PROFILE))).toContain(
      "href={`/clients/${client.id}?tab=treatment`}",
    );
    expect(codeOnly(read(HISTORY))).toContain(
      "href={`/clients/${clientId}/intake?intake=${row.id}`}",
    );
  });
});

describe("RESP-CLIENT-INTAKE-01: the slice did not grow", () => {
  it("the unmeasured Client Profile link (back to the list) is still a bare <Link>", () => {
    const code = codeOnly(read(PROFILE));
    expect(code).toContain('"/clients"');
    expect(code).toMatch(/<Link\s+href=\{directoryReturnTo \?\? "\/clients"\}/);
    const edits = code.match(/<Link\s+href=\{`\/clients\/\$\{client\.id\}\/edit`\}/g);
    expect(edits ?? []).toHaveLength(0);
    expect(code.match(/<PendingLink\s+href=\{`\/clients\/\$\{client\.id\}\/edit`\}/g) ?? []).toHaveLength(2);
  });

  it("the two unmeasured Intake links are still bare <Link>", () => {
    const code = codeOnly(read(INTAKE));
    expect(code).toMatch(/<Link\s+href=\{`\/clients\/\$\{id\}\/intake`\}/);
    expect(code).toMatch(
      /<Link\s+href=\{`\/clients\/\$\{id\}\/intake\/assist\?intake=\$\{intake\.id\}`\}/,
    );
  });

  it("the tab bar's own button vocabulary was NOT replaced", () => {
    const code = codeOnly(read(TABBAR));
    expect(code).toContain("PENDING_MARK");
    expect(code).toContain("useTransition()");
    expect(code).toMatch(/aria-busy=\{isPendingTarget \|\| undefined\}/);
  });

  it("pending-link.tsx itself is untouched — this slice only adopts it", () => {
    const src = read("components/pending-link.tsx");
    expect(src.match(/^export function Pending/gm) ?? []).toHaveLength(2);
    expect(src).not.toContain("useState");
    expect(src).not.toContain("useEffect");
    expect(src).not.toContain("useTransition");
  });
});

describe("RESP-CLIENT-INTAKE-01: the live region names the destination", () => {
  it("every label describes the REQUEST, never the outcome", () => {
    for (const row of CONVERTED) {
      expect(row.label).toMatch(/^Opening /);
      expect(row.label).not.toMatch(/opened|loaded|done/i);
    }
  });

  it("labels are distinct per destination", () => {
    const byLabel = new Map<string, Set<string>>();
    for (const row of CONVERTED) {
      if (!byLabel.has(row.label)) byLabel.set(row.label, new Set());
      byLabel.get(row.label)!.add(row.href);
    }
    for (const [label, hrefs] of byLabel) {
      expect(hrefs.size, `"${label}" is used for more than one destination`).toBe(1);
    }
  });
});
