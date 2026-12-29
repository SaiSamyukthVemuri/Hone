import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
describe("server query: authoritative source + probe-specific + studio isolation", () => {
  const QUERIES = read("lib/record-keeping/queries.ts");
  it("getProbeLotInventory reads record_keeping_sterile_items (not dormant probe_lots/probe_lot_id)", () => {
    const fn = QUERIES.slice(QUERIES.indexOf("export async function getProbeLotInventory"));
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    expect(body).toMatch(/\.from\("record_keeping_sterile_items"\)/);
    expect(body).not.toMatch(/probe_lots/);
    expect(body).not.toMatch(/probe_lot_id/);
  });
  it("(0155) selects the id + probe_key, is studio-scoped, and filters to probe-classified rows with a lot", () => {
    const fn = QUERIES.slice(QUERIES.indexOf("export async function getProbeLotInventory"));
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    expect(body).toMatch(/"id, probe_key, lot_number/);
    expect(body).toMatch(/\.eq\("studio_id", studioId\)/);
    expect(body).toMatch(/\.not\("probe_key", "is", null\)/);
    expect(body).not.toMatch(/\.ilike\("item_description"/);
    expect(body).toMatch(/\.not\("lot_number", "is", null\)/);
  });
  it("(0182 / Finding C) the WIRING is pinned: lockstep ids, both maps, fail-closed mapping", () => {
    const fn = QUERIES.slice(
      QUERIES.indexOf("export async function getProbeLotSuggestions"),
    );
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    const code = body
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    expect(code).toMatch(/map\[slot\]\.lastCharted = lot;/);
    expect(code).toMatch(
      /map\[slot\]\.lastChartedInventoryItemId = inventoryItemId;/,
    );
    expect(code).toMatch(/seedLastCharted\(\s*byKey,/);
    expect(code).toMatch(/seedLastCharted\(\s*byLabel,/);
    expect(code).toMatch(
      /\[\.\.\.Object\.values\(byKey\), \.\.\.Object\.values\(byLabel\)\]/,
    );
    expect(code).toMatch(/lifecycle\.ok[\s\S]{0,160}:\s*"unknown"/);
    expect(code).not.toMatch(/lifecycle\.ok[\s\S]{0,160}:\s*"current"/);
    expect(code).toMatch(/if \(!id\) continue;/);
  });
  it("(0182 / Finding C) the lifecycle AUTHORITY read applies none of the picker's filters", () => {
    const fn = QUERIES.slice(
      QUERIES.indexOf("export async function getInventoryLifecycleByIds"),
    );
    expect(fn.length).toBeGreaterThan(0);
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    const code = body
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    expect(code).toMatch(/\.eq\("studio_id", studioId\)/);
    expect(code).toMatch(/\.in\("id", unique\)/);
    expect(code).toMatch(/\.select\("id, expiry_date, date_discarded, used_up_on"\)/);
    expect(code).not.toMatch(/probe_key/);
    expect(code).not.toMatch(/lot_number/);
    expect(code).not.toMatch(/\.limit\(/);
    expect(code).not.toMatch(/service_role|admin/i);
    expect(code).toMatch(/if \(error\) return \{ ok: false \}/);
  });
  it("(0182) SELECTS date_discarded but never FILTERS on it — the foundational read", () => {
    const fn = QUERIES.slice(
      QUERIES.indexOf("export async function getProbeLotInventory"),
    );
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    const code = body
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    expect(code).toMatch(/date_discarded/);
    expect(code).toMatch(/dateDiscarded: r\.date_discarded/);
    expect(code).not.toMatch(/\.is\("date_discarded"/);
    expect(code).not.toMatch(/\.not\("date_discarded"/);
  });
});
describe("selector component: id identity, manual entry, expired handling", () => {
  const SELECT = read("components/probe-lot-select.tsx");
  it("always renders an editable text input; typing calls onManualChange and clears the link", () => {
    expect(SELECT).toMatch(/data-testid="probe-lot-input"/);
    expect(SELECT).toMatch(/onManualChange\(e\.target\.value\)/);
  });
  it("(0155) selection emits the inventory option and keys/selects by inventory id (not lot number)", () => {
    expect(SELECT).toMatch(/onSelectInventory\(o\)/);
    expect(SELECT).toMatch(/key=\{o\.id\}/);
    expect(SELECT).toMatch(/aria-selected=\{selectedInventoryItemId === o\.id\}/);
    expect(SELECT).toMatch(/data-testid=\{`probe-lot-option-\$\{o\.id\}`\}/);
  });
  it("shows linked/manual badges + the probe-specific empty state", () => {
    expect(SELECT).toMatch(/Inventory linked/);
    expect(SELECT).toMatch(/Manual entry, not linked to inventory/);
    expect(SELECT).toMatch(/No active inventory lot for this probe/);
  });
  it("links to the probe inventory and flags expired lots; large tap targets; blur-safe select", () => {
    expect(SELECT).toMatch(/inventoryHref/);
    expect(SELECT).toMatch(/Manage probe inventory/);
    expect(SELECT).toMatch(/Expired/);
    expect(SELECT).toMatch(/onMouseDown=/);
    expect(SELECT).toMatch(/min-h-\[2\.75rem\]/);
  });
  it("(0182) the default shortlist is CURRENT STOCK, via the SHARED predicate", () => {
    expect(SELECT).toMatch(/options\.filter\(isCurrentStock\)/);
    expect(SELECT).toMatch(
      /import \{[\s\S]{0,200}isCurrentStock,[\s\S]{0,200}\} from "@\/lib\/record-keeping\/probe-lot-inventory"/,
    );
    expect(SELECT).not.toMatch(/options\.filter\(\(o\) => !o\.isExpired\)/);
  });
  it("(0182) a discarded lot is LABELLED and remains findable by typing", () => {
    expect(SELECT).toMatch(/o\.isDiscarded &&/);
    expect(SELECT).toMatch(/>\s*Discarded\s*</);
    expect(SELECT).toMatch(/const base = q \? options : active/);
  });
});
describe("form wiring: durable link + snapshot (no dormant FK)", () => {
  const FORM = read(
    "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx",
  );
  it("(0155) renders ProbeLotSelect bound to the probe-specific options + the link id", () => {
    expect(FORM).toMatch(/<ProbeLotSelect/);
    expect(FORM).toMatch(/value=\{draft\.probeLotNumber\}/);
    expect(FORM).toMatch(/selectedInventoryItemId=\{draft\.probeInventoryItemId\}/);
    expect(FORM).toMatch(/options=\{probeOptions\}/);
    expect(FORM).toMatch(/inventoryHref="\/records\?section=sterile"/);
  });
  it("submits the inventory item id + never uses the dormant probe_lot_id", () => {
    expect(FORM).toMatch(/probeInventoryItemId: draft\.probeInventoryItemId/);
    expect(FORM).not.toMatch(/probe_lot_id/);
  });
  it("selecting/typing a lot marks manual/link state so a probe switch behaves correctly", () => {
    expect(FORM).toMatch(/setLotOwnerProbeKey\(draft\.probeKey\);/);
    expect(FORM).not.toMatch(/setLotEditedManually/);
  });
});
describe("page + view thread the inventory through to the form", () => {
  const PAGE = read("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx");
  const VIEW = read(
    "app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view.tsx",
  );
  it("the session page loads the inventory for electrolysis and passes it down", () => {
    expect(PAGE).toContain("const todayLocal = todayInTz(studio.timezone)");
    expect(PAGE).toContain("getProbeLotInventory(studio.id, todayLocal)");
    expect(PAGE).toContain("getProbeLotSuggestions(studio.id, todayLocal)");
    expect(PAGE).toMatch(/probeLotInventory=\{probeLotInventory\}/);
  });
  it("the view forwards probeLotInventory to every BlockSetupForm mount", () => {
    expect(VIEW).toMatch(/probeLotInventory=\{probeLotInventory\}/);
  });
});
