import { describe, expect, it } from "vitest";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
// @ts-expect-error - .mjs utilities ship without type declarations
import { classify, STORAGE_DB_TEST, WEBKIT_PAYMENT_SEEDS, storagePolicyDeps, touchesStorageDeps } from "../../scripts/classify-changes.mjs";
// @ts-expect-error - .mjs utilities ship without type declarations
import { forwardClosure, reverseClosure } from "../../scripts/import-graph.mjs";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";
type R = { storage_photos: boolean; webkit_surface: boolean; database: boolean; payment: boolean; full_matrix_required: boolean };
const c = (...f: string[]) => classify(f) as R;

describe("forward closure of lane seeds", () => {
  it("follows cycles and directory imports but stops at ignored paths and non-source targets", () => {
    const root = makeTmpDir("lane-graph-");
    const files = {
      "start.spec.ts": 'import "@/nested.ts"; require("./asset.json"); import("./coverage/helper")',
      "nested.ts/index.tsx": 'export * from "../start.spec"; import "./leaf.cjs"',
      "nested.ts/leaf.cjs": 'require("./end.mjs")',
      "nested.ts/end.mjs": "",
      "asset.json": 'import "./unrelated"',
      "coverage/helper.ts": 'import "../unrelated"',
      "unrelated.ts": "",
    };
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    expect(forwardClosure(root, ["missing.ts", "./start.spec.ts", "nested.ts", "asset.json", "coverage/helper.ts"])).toEqual(new Set());
    expect(forwardClosure(root, ["start.spec.ts"])).toEqual(new Set([
      "start.spec.ts", "nested.ts/index.tsx", "nested.ts/leaf.cjs", "nested.ts/end.mjs", "asset.json", "coverage/helper.ts",
    ]));
  });

  it("reads a source symlink but never walks through a directory symlink", () => {
    const root = makeTmpDir("lane-links-");
    mkdirSync(path.join(root, "real"));
    writeFileSync(path.join(root, "real/helper.ts"), 'import "./other"');
    writeFileSync(path.join(root, "real/other.ts"), "");
    writeFileSync(path.join(root, "other.ts"), "");
    symlinkSync("real", path.join(root, "link"), "dir");
    symlinkSync("real/helper.ts", path.join(root, "alias.js"));
    writeFileSync(path.join(root, "start.ts"), 'import "./link/helper"; import "./alias.js"');
    expect(forwardClosure(root, ["link/helper.ts"])).toEqual(new Set());
    expect(forwardClosure(root, ["start.ts"])).toEqual(new Set(["start.ts", "link/helper.ts", "alias.js", "other.ts"]));
  });
});

describe("storage_photos: only a diff that can touch storage starts the storage lane", () => {
  it("a database change that names no storage does not", () => {
    const r = c("supabase/migrations/0391_retire_direct_public_lead_inserts.sql");
    expect(r.database).toBe(true);
    expect(r.storage_photos).toBe(false);
  });
  it("a migration that names storage, buckets or treatment images does", () => {
    expect(c("supabase/migrations/0099_treatment_image_notes.sql").storage_photos).toBe(true);
    expect(c("supabase/migrations/0093_harden_treatment_image_storage.sql").storage_photos).toBe(true);
  });
  it("the signed-URL DB test, everything it imports, the photo libraries and storage config do", () => {
    for (const f of [STORAGE_DB_TEST, "lib/images/upload.ts", "supabase/config.toml", "tests/db/helpers/harness.ts"]) expect(c(f).storage_photos, f).toBe(true);
    const closure = forwardClosure(process.cwd(), [STORAGE_DB_TEST]) as Set<string>;
    expect(closure.has(STORAGE_DB_TEST)).toBe(true);
    expect(closure.size).toBeGreaterThan(1);
    for (const f of closure) if (/^(lib|tests\/db\/helpers)\//.test(f)) expect(c(f).storage_photos, f).toBe(true);
  });
  it("FAIL-SAFE: an unreadable migration, shared infrastructure and the full matrix all do", () => {
    expect(c("supabase/migrations/0999_not_in_tree.sql").storage_photos).toBe(true);
    expect(c("lib/supabase/server.ts").storage_photos).toBe(true);
    expect(c("package.json").storage_photos).toBe(true);
  });
  it("a mixed diff is judged by its most storage-touching file", () => {
    expect(c("supabase/migrations/0391_retire_direct_public_lead_inserts.sql", "supabase/migrations/0099_treatment_image_notes.sql").storage_photos).toBe(true);
  });
  it("a documentation-only or unrelated application diff does not", () => {
    expect(c("docs/README.md").storage_photos).toBe(false);
    expect(c("app/(app)/financials/analytics/charts.tsx").storage_photos).toBe(false);
  });
});
describe("webkit_surface: only the quick-checkout surface of the payment lane starts WebKit", () => {
  it("the payment lane without the quick-checkout surface does not", () => {
    const r = c("lib/billing/stripe-webhook.ts");
    expect(r.payment).toBe(true);
    expect(r.webkit_surface).toBe(false);
  });
  it("quick checkout, everything its specs import, the payment e2e and the payment fixtures do", () => {
    for (const f of [...WEBKIT_PAYMENT_SEEDS, "lib/billing/quick-checkout.ts", "e2e-payment/helpers/payment-fixture.ts", "playwright.payment.config.ts", "tests/db/helpers/payment-seed.ts"]) {
      expect(c(f).webkit_surface, f).toBe(true);
    }
    const closure = forwardClosure(process.cwd(), WEBKIT_PAYMENT_SEEDS) as Set<string>;
    for (const f of closure) if (/^(lib|components)\//.test(f)) expect(c(f).webkit_surface, f).toBe(true);
  });
  it("a payment migration does, an unrelated one does not, an unreadable one does", () => {
    expect(c("supabase/migrations/0093_harden_treatment_image_storage.sql").webkit_surface).toBe(true);
    expect(c("supabase/migrations/0391_retire_direct_public_lead_inserts.sql").webkit_surface).toBe(false);
    expect(c("supabase/migrations/0999_not_in_tree.sql").webkit_surface).toBe(true);
  });
  it("FAIL-SAFE: the full matrix and shared infrastructure do; a mixed diff is judged by its most WebKit-touching file", () => {
    expect(c("package.json").webkit_surface).toBe(true);
    expect(c("lib/billing/stripe-webhook.ts", "components/quick-checkout-modal.tsx").webkit_surface).toBe(true);
  });
});
describe("storage_photos: a migration that redefines what the storage policies call or read starts the lane", () => {
  const real = storagePolicyDeps(process.cwd()) as { fns: string[]; tables: string[] };
  it("the dependency list is derived from the policies in the tree and contains the membership helper and its table", () => {
    expect(real.fns).toContain("is_studio_member");
    expect(real.tables).toContain("practitioners");
  });
  it("is derived, not hard-coded: a fixture tree with its own policy yields its own helper and table", () => {
    const root = makeTmpDir("storage-deps-");
    mkdirSync(path.join(root, "supabase/migrations"), { recursive: true });
    const w = (n: string, t: string) => writeFileSync(path.join(root, "supabase/migrations", n), t);
    w("0001_a.sql", "create or replace function public.can_see_blob(x uuid) returns boolean language sql as $$ select exists (select 1 from public.blob_owners where id = x) $$;");
    w("0002_b.sql", 'create policy "p" on storage.objects for select using (public.can_see_blob(owner::uuid));');
    w("0003_c.sql", "create or replace function public.unrelated() returns int language sql as $$ select 1 $$;");
    const d = storagePolicyDeps(root) as { fns: string[]; tables: string[] };
    expect(d.fns).toEqual(["can_see_blob"]);
    expect(d.tables).toEqual(["blob_owners"]);
    expect(touchesStorageDeps("create or replace function public.can_see_blob(x uuid) returns boolean as $$ select true $$;", d)).toBe(true);
    expect(touchesStorageDeps("alter table public.blob_owners add column z int;", d)).toBe(true);
    expect(touchesStorageDeps("create or replace function public.unrelated() returns int as $$ select 2 $$;", d)).toBe(false);
  });
  it("a migration redefining is_studio_member, or altering the membership table, names no storage word and still starts storage_photos", () => {
    const redefine = "create or replace function public.is_studio_member(target_studio_id uuid) returns boolean language sql as $$ select true $$;";
    expect(/storage\.|\bbucket|treatment_image|photo|signed/i.test(redefine)).toBe(false);
    expect(touchesStorageDeps(redefine, real)).toBe(true);
    expect(touchesStorageDeps("alter table public.practitioners add column nickname text;", real)).toBe(true);
    expect(touchesStorageDeps("create table public.unrelated_widgets (id int);", real)).toBe(false);
  });
  it("end to end through classify: a real migration that only alters the membership table starts the lane", () => {
    expect(c("supabase/migrations/0023_practitioner_color.sql").storage_photos).toBe(true);
  });
  it("an empty diff (a re-run) runs everything: both non-required lane flags are true with the full matrix", () => {
    const r = c();
    expect(r.full_matrix_required).toBe(true);
    expect(r.storage_photos).toBe(true);
    expect(r.webkit_surface).toBe(true);
  });
});
describe("storage_photos: grant hardening, policies and triggers on what the storage policies depend on", () => {
  const real = storagePolicyDeps(process.cwd()) as { fns: string[]; tables: string[] };
  const STORAGE_WORDS = /storage\.|\bbucket|treatment_image|photo|signed/i;
  it("REVOKE EXECUTE ON FUNCTION public.is_studio_member starts storage_photos", () => {
    const t = "revoke execute on function public.is_studio_member(uuid) from anon;";
    expect(STORAGE_WORDS.test(t)).toBe(false);
    expect(touchesStorageDeps(t, real)).toBe(true);
    expect(touchesStorageDeps("grant execute on function public.is_studio_member(uuid) to authenticated;", real)).toBe(true);
  });
  it("GRANT and REVOKE on a derived table, and policies and triggers on one, start it; the same on an unrelated table do not", () => {
    for (const t of [
      "revoke insert, update, delete on public.appointments from authenticated;",
      "grant select on table public.practitioners to authenticated;",
      'create policy "x" on public.practitioners for select using (true);',
      'drop policy if exists "x" on public.practitioners;',
      "create constraint trigger t after insert on public.studio_receptionists deferrable initially deferred for each row execute function public.f();",
      "alter table public.practitioners disable trigger all;",
    ]) expect(touchesStorageDeps(t, real), t).toBe(true);
    for (const t of [
      "revoke insert on public.unrelated_widgets from authenticated;",
      'create policy "x" on public.unrelated_widgets for select using (true);',
      "revoke execute on function public.unrelated_fn(uuid) from anon;",
    ]) expect(touchesStorageDeps(t, real), t).toBe(false);
  });
  it("a real grant-hardening migration (0172, revokes DML on appointments) starts the lane through classify with no storage word in it", async () => {
    const { readFileSync } = await import("node:fs");
    expect(STORAGE_WORDS.test(readFileSync("supabase/migrations/0172_revoke_authenticated_appointment_dml.sql", "utf8"))).toBe(false);
    expect(c("supabase/migrations/0172_revoke_authenticated_appointment_dml.sql").storage_photos).toBe(true);
  });
  it("a function a policy calls is in the set BEFORE its definition is parsed: an unparseable or undefined one is still watched", () => {
    const root = makeTmpDir("storage-deps-");
    mkdirSync(path.join(root, "supabase/migrations"), { recursive: true });
    const w = (n: string, t: string) => writeFileSync(path.join(root, "supabase/migrations", n), t);
    w("0001_a.sql", 'create policy "p" on storage.objects for select using (public.can_see_blob(owner::uuid));');
    const d = storagePolicyDeps(root) as { fns: string[]; tables: string[] };
    expect(d.fns).toEqual(["can_see_blob"]);
    expect(touchesStorageDeps("revoke execute on function public.can_see_blob(uuid) from anon;", d)).toBe(true);
    expect(touchesStorageDeps("create or replace function public.can_see_blob(x uuid) returns boolean as 'select true' language sql;", d)).toBe(true);
  });
});
describe("webkit_surface: what renders the quick-checkout modal and action starts the lane (reverse importers)", () => {
  it("components/dashboard-checkout-entry.tsx and components/checkout-button.tsx import the modal, and a change to either starts WebKit", () => {
    for (const f of ["components/dashboard-checkout-entry.tsx", "components/checkout-button.tsx"]) {
      const r = c(f);
      expect(r.payment, f).toBe(true);
      expect(r.webkit_surface, f).toBe(true);
    }
  });
  it("the reverse closure of the seeds contains the wrappers and the pages that render them, and nothing is dropped from the forward side", () => {
    const rev = reverseClosure(process.cwd(), WEBKIT_PAYMENT_SEEDS) as Set<string>;
    for (const f of ["components/dashboard-checkout-entry.tsx", "components/checkout-button.tsx", "app/(app)/dashboard/page.tsx"]) expect(rev.has(f), f).toBe(true);
    for (const f of WEBKIT_PAYMENT_SEEDS) expect(c(f).webkit_surface, f).toBe(true);
  });
  it("an unrelated component is not in it", () => {
    expect(c("components/ui/button.tsx").webkit_surface, "checkout is built with the shared button").toBe(true);
    expect(c("components/ui/metric-tile.tsx").webkit_surface).toBe(false);
  });
});
