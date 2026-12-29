import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Identity readiness, app side. Source contracts: they pin who may WRITE a client's identity, where the studio comes from,
// and that no app code reads a legal name on a receptionist's behalf. The database-level cross-studio and receptionist
// proofs need a local stack and run in the DB lane.

const ROOT = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(ROOT, dir))) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const rel = join(dir, name);
    if (statSync(join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(rel);
  }
  return out;
}
const APP_FILES = [...walk("app"), ...walk("lib"), ...walk("components")];

const STAFF_IDENTITY_WRITERS = [
  "app/(app)/clients/new/actions.ts",
  "app/(app)/clients/[id]/actions.ts",
  "app/(app)/clients/[id]/legal-identity-actions.ts",
  "app/(app)/calendar/actions.ts",
  "app/(app)/settings/import/actions.ts",
];

describe("every staff identity writer takes its studio from the session, never from the request", () => {
  it.each(STAFF_IDENTITY_WRITERS)("%s", (file) => {
    const src = code(read(file));
    expect(src).toMatch(/getCurrentPractitionerWithStudio\(\)/);
    // No studio id is ever read from the form, a URL or a body.
    expect(src).not.toMatch(/formData\.get\(["']studio/);
    expect(src).not.toMatch(/searchParams[^;]*studio_id/);
  });

  it("the profile update, the legal-name write and the quick-create carry the session studio on the write itself", () => {
    const update = code(read("app/(app)/clients/[id]/actions.ts"));
    expect(update).toMatch(/\.update\(\{[\s\S]*?\}\)\s*\.eq\("id", clientId\)\s*\.eq\("studio_id", studio\.id\)/);
    const legal = code(read("app/(app)/clients/[id]/legal-identity-actions.ts"));
    expect(legal).toMatch(/studio_id: studio\.id/);
    expect(legal).toMatch(/\.eq\("client_id", clientId\)\s*\.eq\("studio_id", studio\.id\)/);
    for (const f of ["app/(app)/clients/new/actions.ts", "app/(app)/calendar/actions.ts"]) {
      expect(code(read(f))).toMatch(/\.insert\(\{\s*studio_id: studio\.id/);
    }
    const quickImport = code(read("app/(app)/settings/import/actions.ts"));
    expect(quickImport).toMatch(/studioId:\s*studio\.id/);
    expect(quickImport).toMatch(/\.rpc\("commit_quick_import_once",\s*\{\s*p_studio:\s*ctx\.studioId,\s*p_practitioner:\s*ctx\.practitionerId/);
    const command = read("supabase/migrations/0725_atomic_quick_import.sql");
    expect(command).toMatch(/where id = p_practitioner and user_id = actor\s+and studio_id = p_studio and active and role = 'owner'/);
    expect(command).toMatch(/insert into public\.clients \(id, studio_id, created_by,[^)]*\)\s*select c\.id,p_studio,p_practitioner,/);
  });
});

describe("legal identity has exactly one writer and no receptionist reader (R4, R5, C-1)", () => {
  // The export registry only CATALOGUES every table (names, tiers, review notes); it reads no row.
  const CATALOGUE = ["lib/export/resource-registry.ts"];
  const touching = (needle: RegExp) =>
    APP_FILES.filter((f) => !CATALOGUE.includes(f)).filter((f) => needle.test(code(read(f))));

  it("only the explicit legal-name action writes client_legal_identities", () => {
    const writers = APP_FILES.filter((f) => {
      const src = code(read(f));
      return /from\("client_legal_identities"\)\s*\.(insert|update|upsert|delete)\(/.test(src);
    });
    expect(writers).toEqual(["app/(app)/clients/[id]/legal-identity-actions.ts"]);
  });

  it("the receptionist legal-name switch has no caller in the app (it stays hidden)", () => {
    expect(touching(/set_receptionist_legal_name_access|studio_legal_name_access|client_legal_name_access_audit/)).toEqual([]);
  });

  it("separates legal-name readers from the receptionist desk and pins every desk RPC to its caller", () => {
    for (const f of touching(/client_legal_identities|can_read_client_legal_identity/)) {
      expect(code(read(f)), f).not.toMatch(/receptionist/i);
    }
    const calls = APP_FILES.flatMap(file => Array.from(
      code(read(file)).matchAll(/\.rpc(?:<[^>]*>)?\(\s*["']([a-z_\d]*receptionist[a-z_\d]*)["']/g),
      match => `${file}:${match[1]}`,
    ));
    expect(calls.sort()).toEqual([
      // Not a desk RPC: the OWNER's Team page deactivates or reactivates a receptionist. The owner check runs first and the command is scoped to the
      // owner's own studio. It reads and writes no client data and no legal field.
      "app/(app)/settings/team/receptionist-actions.ts:set_studio_receptionist_active",
      "app/(desk)/desk/booking-actions.ts:receptionist_book_opening",
      "app/(desk)/desk/booking-actions.ts:receptionist_booking_clients_v3",
      "app/(desk)/desk/booking-actions.ts:receptionist_booking_options",
      "app/(desk)/desk/booking-actions.ts:receptionist_find_openings_v2",
      "app/(desk)/desk/booking-actions.ts:receptionist_studio_timezone",
      "app/(desk)/desk/contact-actions.ts:receptionist_appointment_contact",
      "lib/desk/read.ts:receptionist_calendar_v3",
    ]);
  });

  it("the receptionist projection reads no legal field and returns the literal Name on file only when both names are blank", () => {
    const rules = code(read("lib/clients/directory-rules.ts"));
    expect(rules).not.toMatch(/legal_/);
    expect(rules).toMatch(/const blank = row\.displayName\.length === 0/);
    expect(rules).toMatch(/blank \? NAME_ON_FILE_LABEL/);
  });
});

describe("no name value reaches a log, an error or a URL from the identity actions (R8)", () => {
  it.each(["app/(app)/clients/[id]/actions.ts", "app/(app)/clients/[id]/legal-identity-actions.ts"])("%s", (file) => {
    const src = code(read(file));
    // Every console.error line in these files carries an event name and a code, never a value.
    for (const m of src.matchAll(/console\.error\(([\s\S]*?)\);/g)) {
      expect(m[1], m[1]).not.toMatch(/\b(name|legal_|preferred|given|family|conflicts|patch|current)\b[^"]*[,}]/);
    }
    expect(src).not.toMatch(/redirect\([^)]*(name|legal|preferred)/i);
  });
});

describe("the session is resolved before any submission is parsed (Insurance P-3)", () => {
  it.each([
    ["app/(app)/clients/[id]/actions.ts", "export async function updateClientAction", /parseBaseline\(/],
    ["app/(app)/clients/[id]/legal-identity-actions.ts", "export async function saveLegalIdentityAction", /parseLegalIdentity\(/],
  ])("%s", (file, head, parse) => {
    const body = code(read(file));
    const fn = body.slice(body.indexOf(head));
    expect(fn.search(/getCurrentPractitionerWithStudio\(\)/)).toBeGreaterThan(-1);
    expect(fn.search(/getCurrentPractitionerWithStudio\(\)/)).toBeLessThan(fn.search(parse));
  });
});
