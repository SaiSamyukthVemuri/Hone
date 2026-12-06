import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const LAYOUT = "app/(app)/layout.tsx";
const NAVLINK = "app/(app)/PrimaryNavLink.tsx";
const BELL = read("app/(app)/NotificationsBell.tsx");
const raw = read(LAYOUT) + "\n" + read("app/(app)/HeaderCluster.tsx") + "\n" + BELL;
const shellRaw = read(LAYOUT) + "\n" + read("app/(app)/HeaderCluster.tsx");

const codeOnly = (source: string) =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");

const code = codeOnly(raw);
const navCode = codeOnly(read(NAVLINK));

const ANCHORS = [
  { testId: "nav-wordmark", href: "/dashboard", form: "label", attr: "data-testid" },
  { testId: "nav-dashboard", href: "/dashboard", form: "label", attr: "testId" },
  { testId: "nav-clients", href: "/clients", form: "label", attr: "testId" },
  { testId: "nav-calendar", href: "/calendar", form: "label", attr: "testId" },
  { testId: "nav-waitlist", href: "/waitlist", form: "label", attr: "testId" },
  { testId: "nav-records", href: "/records", form: "label", attr: "testId" },
  { testId: "nav-notifications", href: "/notifications", form: "container", attr: "data-testid" },
] as const;

describe("NAV-ACK-02 · the comment stripper itself", () => {
  it("keeps code and drops prose", () => {
    expect(code).toContain("PendingContainerLink");
    expect(code).toContain('href="/records"');
    expect(raw).toContain("the only one of the seven that needs it");
    expect(code).not.toContain("the only one of the seven that needs it");
  });
});

describe("NAV-ACK-02 · the primary navigation acknowledges", () => {
  it("imports the shipped primitive and no longer imports next/link", () => {
    expect(codeOnly(read(LAYOUT))).toMatch(/import\s*\{[\s\S]*?PendingLink[\s\S]*?\}\s*from\s*"@\/components\/pending-link"/);
    expect(codeOnly(read("app/(app)/NotificationsBell.tsx"))).toMatch(
      /import\s*\{[\s\S]*?PendingContainerLink[\s\S]*?\}\s*from\s*"@\/components\/pending-link"/,
    );
    expect(code).not.toMatch(/from\s*"next\/link"/);
    expect(code).not.toMatch(/<Link[\s>]/);
  });

  it("renders exactly seven acknowledging anchors — six labels, one container (Business is its own leaf menu)", () => {
    const labels = code.match(/<PendingLink[\s>]/g) ?? [];
    const sections = code.match(/<PrimaryNavLink[\s>]/g) ?? [];
    const containers = code.match(/<PendingContainerLink[\s>]/g) ?? [];
    expect(labels.length + sections.length).toBe(6);
    expect(containers).toHaveLength(1);
  });

  it("the section leaf really delegates to the shipped primitive", () => {
    expect(navCode).toContain('from "@/components/pending-link"');
    expect(navCode.match(/<PendingLink[\s>]/g) ?? []).toHaveLength(1);
    expect(navCode).not.toMatch(/from\s*"next\/link"/);
    expect(navCode).not.toMatch(/<Link[\s>]/);
    expect(navCode).toContain("pendingLabel={pendingLabel}");
  });

  for (const anchor of ANCHORS) {
    it(`${anchor.testId} is present, addressable and points at ${anchor.href}`, () => {
      expect(code).toContain(`${anchor.attr}="${anchor.testId}"`);
      const spelling = anchor.href === WAITLIST_PATH ? "href={WAITLIST_PATH}" : `href="${anchor.href}"`;
      expect(code).toContain(spelling);
    });
  }
});

describe("NAV-ACK-02 · the bell takes the CONTAINER form, and only it", () => {
  const bellTag = /<PendingContainerLink[\s\S]*?data-testid="nav-notifications"[\s\S]*?>/;

  it("is the container form", () => {
    expect(code).toMatch(bellTag);
  });

  it("is NOT the label form", () => {
    expect(code).not.toMatch(
      /<PendingLink[\s\S]{0,400}?data-testid="nav-notifications"/,
    );
  });

  it("does not re-declare `relative` — the primitive owns that class", () => {
    const tag = code.match(bellTag)?.[0] ?? "";
    expect(tag).not.toMatch(/className="[^"]*\brelative\b/);
    expect(code).toMatch(/className="absolute -right-0\.5 -top-0\.5/);
  });
});

describe("NAV-ACK-02 · a pending label describes the REQUEST, never the outcome", () => {
  const labels = [...code.matchAll(/pendingLabel="([^"]+)"/g)].map((m) => m[1]);

  it("every anchor carries one", () => {
    expect(labels).toHaveLength(ANCHORS.length);
  });

  it("names the destination and stays in flight", () => {
    for (const label of labels) {
      expect(label).toMatch(/^Opening .+…$/);
      expect(label).not.toMatch(/\b(Opened|Loaded|Done|Ready|Complete)\b/i);
    }
    expect(new Set(labels).size).toBe(6);
  });
});

describe("NAV-ACK-02 · adopting the contract changed nothing else", () => {
  it("the shell stays a SERVER component", () => {
    expect(shellRaw).not.toMatch(/^"use client";/m);
  });

  it("the bell is the one client leaf of the slot, and imports no server-only module", () => {
    expect(BELL).toMatch(/^"use client";/m);
    expect(BELL).not.toMatch(/from "(next\/headers|server-only|@\/lib\/supabase\/[^"]*)"/);
  });

  it("marks the current section, and marks exactly one", () => {
    expect(navCode).toContain('aria-current={current ? "page" : undefined}');
    expect(navCode.match(/aria-current/g) ?? []).toHaveLength(1);
    expect(navCode).toContain("isCurrentSection");
  });

  it("the current-section rule distinguishes Dashboard from Business", () => {
    expect(code).toMatch(/href="\/dashboard"\s+match="exact"/);
    expect(code).toMatch(/\{practitioner\.role === "owner" && <BusinessMenu \/>\}/);
    expect(code).not.toMatch(/href="\/dashboard\/capacity"/);
    expect(code).toMatch(/href="\/clients"\s+match="section"/);
  });

  it("keeps the accessible names the two icon/wordmark controls already had", () => {
    expect(code).toContain('aria-label="Go to Dashboard"');
    expect(code).toContain("aria-label={label}");
  });

  it("adds no dependency, provider or second mechanism", () => {
    expect(code).not.toContain("useLinkStatus");
    expect(code).not.toContain("useTransition");
    expect(code).not.toContain("useState");
    expect(code).not.toContain("onClick");
  });

  it("leaves the desktop-only mode boundary at lg, untouched", () => {
    expect(code).toMatch(/className="hidden items-center gap-0\.5 whitespace-nowrap text-sm lg:flex lg:gap-1"/);
  });
});

describe("NAV-ACK-02 · the owner's Business menu keeps the acknowledgement contract", () => {
  const menu = codeOnly(read("app/(app)/BusinessMenu.tsx"));
  it("renders its two destinations through the shipped PendingLink, each with a request-describing label", () => {
    expect(menu).toContain('from "@/components/pending-link"');
    expect(menu.match(/<PendingLink[\s>]/g) ?? []).toHaveLength(1);
    expect(menu).toContain("pendingLabel={`Opening ${item.label}…`}");
    expect(menu).not.toMatch(/from\s*"next\/link"/);
  });
  it("its trigger keeps the nav-business test id", () => {
    expect(menu).toContain('data-testid="nav-business"');
  });
});
