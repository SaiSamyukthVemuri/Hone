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
// The profile's tab bodies moved into their own files under _profile/tabs.
const PHOTOS_TAB = "app/(app)/clients/[id]/_profile/tabs/PhotosTab.tsx";
const BILLING_TAB = "app/(app)/clients/[id]/_profile/tabs/BillingTab.tsx";
const HEALTH_TAB = "app/(app)/clients/[id]/_profile/tabs/HealthTab.tsx";
const MESSAGES_TAB = "app/(app)/clients/[id]/_profile/tabs/MessagesTab.tsx";
const SESSIONS_TAB = "app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx";
const TABS = [PHOTOS_TAB, BILLING_TAB, HEALTH_TAB, MESSAGES_TAB, SESSIONS_TAB] as const;
const ALL = [PROFILE, INTAKE, HISTORY, ...TABS] as const;
const CONVERTED = [
  { file: PROFILE, href: "/sessions/new`", label: "Opening new session…", count: 1 },
  { file: PROFILE, href: "?tab=notes`", label: "Opening consultation…", count: 1 },
  { file: HEALTH_TAB, href: "/intake`", label: "Opening intake…", count: 2 },
  { file: HEALTH_TAB, href: "?tab=notes`", label: "Opening consultation…", count: 2 },
  { file: HEALTH_TAB, href: "/edit`", label: "Opening the client editor…", count: 1 },
  { file: MESSAGES_TAB, href: "/edit`", label: "Opening the client editor…", count: 1 },
  { file: MESSAGES_TAB, href: "?tab=health`", label: "Opening Health & Forms…", count: 1 },
  { file: SESSIONS_TAB, href: "chartHref", label: "Opening session…", count: 1 },
  { file: SESSIONS_TAB, href: "receiptViewHref", label: "Opening the receipt…", count: 1 },
  { file: SESSIONS_TAB, href: "?tab=photos&photo_session=", label: "Opening session photos…", count: 1 },
  { file: SESSIONS_TAB, href: "/calendar/${appointment.id}`", label: "Opening the appointment…", count: 1 },
  { file: SESSIONS_TAB, href: "pageHref", label: "Opening treatment timeline page…", count: 2 },
  { file: PHOTOS_TAB, href: "?tab=photos`", label: "Opening all photos…", count: 1 },
  { file: PHOTOS_TAB, href: "imagesHref", label: "Opening older photos…", count: 1 },
  { file: PHOTOS_TAB, href: "/sessions/${open.sessionId}`", label: "Opening the linked session…", count: 1 },
  { file: BILLING_TAB, href: "?view=history`", label: "Opening the statement…", count: 2 },
  { file: BILLING_TAB, href: "receiptViewHref", label: "Opening the receipt…", count: 1 },
  { file: PROFILE, href: "/edit`", label: "Opening the client editor…", count: 2 },
  { file: PROFILE, href: "/edit#client-archive`", label: "Opening client archive settings…", count: 1 },
  { file: PROFILE, href: "/edit#client-pause`", label: "Opening client pause settings…", count: 1 },
  { file: PROFILE, href: "?view=history`", label: "Opening the statement…", count: 1 },
  { file: PROFILE, href: "&note=consultation#clinical-notes-consultation`", label: "Opening a consultation note…", count: 1 },
  { file: PROFILE, href: "/clinical-notes/print`", label: "Opening the printable notes…", count: 1 },
  { file: PROFILE, href: "/clients/${firstVisitMatch.clientId}`", label: "Opening the matching client…", count: 1 },
  { file: INTAKE, href: "/clients/${id}`", label: "Opening client…", count: 2 },
  { file: HISTORY, href: "?intake=${row.id}`", label: "Opening intake version…", count: 1 },
] as const;
describe("RESP-CLIENT-INTAKE-01: every converted control uses the shipped leaf", () => {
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
    for (const file of [PROFILE, HISTORY, ...TABS]) {
      const code = codeOnly(read(file));
      const rawInternal = [
        ...code.matchAll(/<a\b[^>]*?href=\{?[`"]\/[^`"]*/g),
      ].map((m) => m[0]);
      expect(rawInternal, `${file} still has a raw internal <a>`).toEqual([]);
    }
  });
  it("the client profile has no raw anchor; its contact links (mailto:, tel:) live in Client information", () => {
    const code = codeOnly(read(PROFILE));
    expect(code.match(/<a\b/g) ?? []).toHaveLength(0);
    const info = codeOnly(read("app/(app)/clients/[id]/_profile/ClientInformationPanel.tsx"));
    expect(info).toContain("telHref(");
    for (const m of info.matchAll(/<a\b[^>]*?href=\{([^}]*)\}/g)) expect(m[1]).toMatch(/^`mailto:|^telHref\(/);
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
