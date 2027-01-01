import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
vi.mock("server-only", () => ({}));
type Row = Record<string, unknown>;
const TEMPLATES: Row[] = [
  { id: "t-photo", studio_id: "s1", form_type: "photo_consent", status: "active", title: "Photo", is_live: true, version: 1, body: "Editable copy" },
  { id: "t-card", studio_id: "s1", form_type: "card_authorization", status: "active", title: "Card authorization", is_live: true, version: 2 },
  { id: "t-flipped", studio_id: "s1", form_type: "general", status: "archived", title: "Card authorization (old)", is_live: false, version: 1 },
  { id: "t-future", studio_id: "s1", form_type: "something_new", status: "active", title: "Future", is_live: true, version: 1 },
  { id: "t-other", studio_id: "s2", form_type: "card_authorization", status: "active", title: "Other studio card", is_live: true, version: 1 },
];
const CARDS: Row[] = [
  { studio_id: "s1", client_id: "c1", card_authorization_signature_id: "g3" },
];
const SIGNATURES: Row[] = [
  { id: "older", studio_id: "s1", client_id: "c1", template_id: "t-photo", signed_at: "2026-09-01T00:00:00Z", response: "accepted" },
  { id: "other", studio_id: "s1", client_id: "c2", template_id: "t-photo", signed_at: "2026-11-01T00:00:00Z" },
  {
    id: "g1", studio_id: "s1", client_id: "c1", template_id: "t-photo", signed_at: "2026-10-01T00:00:00Z",
    template_version: 1, response: "denied", template_body_snapshot: "Signed copy", signature_name: "Signer",
    template_hash: "hash", response_label_snapshot: "No", template_title_snapshot: "Original", created_at: "2026-10-01T00:00:01Z",
  },
  { id: "g2", studio_id: "s1", client_id: "c1", template_id: "t-card", signed_at: "2026-10-02T00:00:00Z" },
  { id: "g3", studio_id: "s1", client_id: "c1", template_id: "t-flipped", signed_at: "2026-10-03T00:00:00Z" },
  { id: "g4", studio_id: "s1", client_id: "c1", template_id: "t-future", signed_at: "2026-10-04T00:00:00Z" },
  { id: "g5", studio_id: "s1", client_id: "c1", template_id: "t-deleted", signed_at: "2026-10-05T00:00:00Z" },
];
const reads: { table: string; columns: string; filters: string[] }[] = [];
let failTable: string | null = null;
afterEach(() => {
  failTable = null;
  vi.restoreAllMocks();
});
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const entry = { table, columns: "*", filters: [] as string[] };
      reads.push(entry);
      let rows =
        table === "consent_form_templates" ? [...TEMPLATES]
        : table === "client_payment_methods" ? [...CARDS]
        : [...SIGNATURES];
      const q: Record<string, unknown> = {
        select: (fields: string) => { entry.columns = fields; return q; },
        eq: (col: string, val: unknown) => { entry.filters.push(`eq:${col}`); rows = rows.filter((r) => r[col] === val); return q; },
        neq: (col: string, val: unknown) => { entry.filters.push(`neq:${col}`); rows = rows.filter((r) => r[col] !== val); return q; },
        not: (col: string, op: string, list: string) => {
          entry.filters.push(`not:${col}`);
          if (op === "is") { rows = rows.filter((r) => r[col] != null); return q; }
          const ids = list.replace(/[()]/g, "").split(",");
          rows = rows.filter((r) => !ids.includes(String(r[col])));
          return q;
        },
        in: (col: string, list: unknown[]) => { entry.filters.push(`in:${col}`); rows = rows.filter((r) => list.includes(r[col])); return q; },
        order: (col: string, { ascending }: { ascending: boolean }) => {
          entry.filters.push(`order:${col}:${ascending}`);
          rows.sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (ascending ? 1 : -1));
          return q;
        },
        then: (res: (v: unknown) => void) => {
          if (table === failTable) return res({ data: null, error: { code: "XX000" } });
          const columns = entry.columns.split(/,\s*/);
          const data = entry.columns === "*" ? rows : rows.map((row) =>
            Object.fromEntries(columns.map((key) => [key, row[key]])));
          res({ data, error: null });
        },
      };
      return q;
    },
  }),
}));
describe("profile consent projections", () => {
  it("reads only status fields and excludes signatures tied to a card even after a form changes type", async () => {
    const { checkConsentTemplatesForStudio, getLatestSignaturesForPractitionerView } = await import("@/lib/consent/queries");
    const scope = { includeCardAuthorization: false, summaryOnly: true } as const;
    reads.length = 0;
    const check = await checkConsentTemplatesForStudio("s1", scope);
    expect(check).toStrictEqual({ status: "ok", templates: [
      { id: "t-photo", title: "Photo", form_type: "photo_consent", status: "active", is_live: true, version: 1 },
      { id: "t-flipped", title: "Card authorization (old)", form_type: "general", status: "archived", is_live: false, version: 1 },
    ] });
    expect(reads[0].columns.split(/,\s*/).sort()).toEqual(["form_type", "id", "is_live", "status", "title", "version"]);
    expect(reads[0].filters).toEqual(["eq:studio_id", "in:form_type", "order:status:true", "order:created_at:false"]);
    expect(await getLatestSignaturesForPractitionerView("s1", "c1", scope)).toStrictEqual([
      { template_id: "t-photo", template_version: 1, response: "denied", signed_at: "2026-10-01T00:00:00Z" },
    ]);
    expect(reads.at(-1)?.columns.split(/,\s*/).sort()).toEqual(["response", "signed_at", "template_id", "template_version"]);
    expect(reads.at(-1)?.filters).toEqual(["eq:studio_id", "eq:client_id", "in:template_id", "not:id", "order:signed_at:false"]);
  });
  it("keeps card status for Billing and the full signed and editable copies for Health and Settings", async () => {
    const { checkConsentTemplatesForStudio, getLatestSignaturesForPractitionerView } = await import("@/lib/consent/queries");
    const owner = { includeCardAuthorization: true };
    const summary = await getLatestSignaturesForPractitionerView("s1", "c1", { ...owner, summaryOnly: true });
    expect(summary.find((s) => s.template_id === "t-card")?.signed_at).toBe("2026-10-02T00:00:00Z");
    expect(summary.every((s) => !("template_body_snapshot" in s))).toBe(true);
    const full = await getLatestSignaturesForPractitionerView("s1", "c1", owner);
    expect(full.find((s) => s.id === "g1")).toStrictEqual({
      id: "g1", template_id: "t-photo", template_version: 1, response: "denied", signed_at: "2026-10-01T00:00:00Z",
      template_title_snapshot: "Original", template_body_snapshot: "Signed copy", signature_name: "Signer",
      template_hash: "hash", response_label_snapshot: "No", created_at: "2026-10-01T00:00:01Z",
    });
    const check = await checkConsentTemplatesForStudio("s1", owner);
    expect(check.status === "ok" && check.templates.find((t) => t.id === "t-photo")?.body).toBe("Editable copy");
  });
  it.each(["consent_form_templates", "client_payment_methods", "client_consent_signatures"])(
    "fails closed on a staff summary read error in %s",
    async (table) => {
      const { checkConsentTemplatesForStudio, getLatestSignaturesForPractitionerView } = await import("@/lib/consent/queries");
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      failTable = table;
      reads.length = 0;
      const scope = { includeCardAuthorization: false, summaryOnly: true } as const;
      if (table === "consent_form_templates") {
        expect(await checkConsentTemplatesForStudio("s1", scope)).toEqual({ status: "unavailable" });
      }
      expect(await getLatestSignaturesForPractitionerView("s1", "c1", scope)).toEqual([]);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("consent_signatures_for_practitioner_failed"));
      expect(reads.some((r) => r.table === "client_consent_signatures")).toBe(table === "client_consent_signatures");
    },
  );
});
describe("consent loaders: card authorization is excluded at the query for a non-owner", () => {
  it("templates: includeCardAuthorization:false never returns the card template", async () => {
    const { getConsentTemplatesForStudio } = await import("@/lib/consent/queries");
    reads.length = 0;
    const out = await getConsentTemplatesForStudio("s1", { includeCardAuthorization: false });
    expect(out.map((t) => t.id).sort()).toEqual(["t-flipped", "t-photo"]);
    expect(reads[0].filters).toContain("in:form_type");
  });
  it("signatures: a card-authorization signature row is never returned or selected", async () => {
    const { getLatestSignaturesForPractitionerView } = await import("@/lib/consent/queries");
    reads.length = 0;
    const out = await getLatestSignaturesForPractitionerView("s1", "c1", { includeCardAuthorization: false });
    expect(out.map((s) => s.template_id)).toEqual(["t-photo"]);
    const signatureRead = reads.find((r) => r.table === "client_consent_signatures");
    expect(signatureRead?.filters).toContain("in:template_id");
  });
  it("signatures: classified by what was signed, and fail closed", async () => {
    const { getLatestSignaturesForPractitionerView } = await import("@/lib/consent/queries");
    const out = await getLatestSignaturesForPractitionerView("s1", "c1", { includeCardAuthorization: false });
    const ids = out.map((s) => s.id);
    expect(ids).not.toContain("g3");
    expect(ids).not.toContain("g4");
    expect(ids).not.toContain("g5");
    expect(ids).not.toContain("g2");
    expect(ids).toEqual(["g1"]);
  });
  it("another studio's owner asking for studio s2 never sees studio s1 signatures", async () => {
    const { getLatestSignaturesForPractitionerView } = await import("@/lib/consent/queries");
    expect(await getLatestSignaturesForPractitionerView("s2", "c1", { includeCardAuthorization: false })).toEqual([]);
    expect((await getLatestSignaturesForPractitionerView("s2", "c1", { includeCardAuthorization: true })).length).toBe(0);
  });
  it("the owner path (and every other caller) is unchanged", async () => {
    const { getConsentTemplatesForStudio, getLatestSignaturesForPractitionerView } = await import("@/lib/consent/queries");
    reads.length = 0;
    expect((await getConsentTemplatesForStudio("s1", { includeCardAuthorization: true })).map((t) => t.id).sort()).toEqual(["t-card", "t-flipped", "t-future", "t-photo"]);
    expect((await getConsentTemplatesForStudio("s1", { includeCardAuthorization: true })).length).toBe(4);
    expect((await getLatestSignaturesForPractitionerView("s1", "c1", { includeCardAuthorization: true })).length).toBe(5);
    expect(reads.some((r) => r.filters.includes("in:form_type") || r.filters.includes("in:template_id"))).toBe(false);
  });
});
describe("only an active owner reaches the card-authorization read", () => {
  it.each(["admin"])("role %j is not an owner", async (role) => {
    const { canViewClientBilling } = await import("@/lib/clients/profile-tabs");
    expect(canViewClientBilling(role as string | null | undefined)).toBe(false);
  });
});
describe("the profile page asks for the scope per viewer, and card authorization stays in Billing", () => {
  const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
  it("every profile consent read passes includeCardAuthorization: isOwner", () => {
    expect(page).toMatch(/checkConsentTemplatesForStudio\(studio\.id, \{ includeCardAuthorization: isOwner, summaryOnly: true \}\)/);
    expect(page).toMatch(/activeTab === "health"\s*\? getLatestSignaturesForPractitionerView\(studio\.id, client\.id, \{ includeCardAuthorization: isOwner \}\)/);
    expect(page).toMatch(/needsConsent && activeTab !== "health"\s*\? getLatestSignaturesForPractitionerView\(studio\.id, client\.id, \{ includeCardAuthorization: isOwner, summaryOnly: true \}\)/);
  });
  it("the card-authorization derivation lives only inside the owner Billing block", () => {
    // The derivation moved into BillingTab, which page.tsx mounts once, inside the owner Billing block.
    const tab = readFileSync("app/(app)/clients/[id]/_profile/tabs/BillingTab.tsx", "utf8");
    const at = tab.indexOf('t.form_type === "card_authorization"');
    expect(at).toBeGreaterThan(-1);
    expect(tab.indexOf('t.form_type === "card_authorization"', at + 1)).toBe(-1);
    expect(page).not.toContain('"card_authorization"');
    const mount = page.indexOf("<BillingTab");
    expect(mount).toBeGreaterThan(-1);
    expect(page.indexOf("<BillingTab", mount + 1)).toBe(-1);
    const block = page.lastIndexOf('{activeTab === "billing" && isOwner && (', mount);
    expect(block).toBeGreaterThan(-1);
    expect(page.slice(block, mount)).not.toMatch(/\n      \{activeTab === "/);
  });
});
describe("an undefined scope at runtime fails closed (Privacy H-1)", () => {
  it.each([undefined, null, "yes", 1])("includeCardAuthorization %j hides card authorization", async (v) => {
    const { getConsentTemplatesForStudio, getLatestSignaturesForPractitionerView } = await import("@/lib/consent/queries");
    const scope = { includeCardAuthorization: v } as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect((await getConsentTemplatesForStudio("s1", scope)).map((t) => t.id)).not.toContain("t-card");
    const ids = (await getLatestSignaturesForPractitionerView("s1", "c1", scope)).map((s) => s.id);
    expect(ids).toEqual(["g1"]);
  });
  it("a missing scope object entirely also hides it", async () => {
    const { getLatestSignaturesForPractitionerView } = await import("@/lib/consent/queries");
    const ids = (await getLatestSignaturesForPractitionerView("s1", "c1", {} as any)).map((s) => s.id); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(ids).toEqual(["g1"]);
  });
});
describe("no caller can read card authorization by omission", () => {
  it("every call to the two loaders names includeCardAuthorization", async () => {
    const { execSync } = await import("node:child_process");
    const files = execSync(
      "grep -rlE 'getConsentTemplatesForStudio|checkConsentTemplatesForStudio|getLatestSignaturesForPractitionerView' app lib components --include=*.ts --include=*.tsx",
      { encoding: "utf8" },
    ).split("\n").filter((f) => f && f !== "lib/consent/queries.ts");
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      const calls = src.match(/(getConsentTemplatesForStudio|checkConsentTemplatesForStudio|getLatestSignaturesForPractitionerView)\([^)]*\)/g) ?? [];
      for (const c of calls) expect(c, `${f}: ${c}`).toMatch(/includeCardAuthorization/);
    }
  });
});
